mod butler;
mod first_run;
mod invitations;
mod rename;
mod trash;
#[cfg(test)]
mod tests;
mod text_zoom;
mod tray;
mod updates;

use butler::{Config, Host, Ownership};
use futures_util::StreamExt;
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    LogicalPosition, Manager, TitleBarStyle, WebviewUrl, WebviewWindowBuilder,
};
use tokio::sync::{Mutex as AsyncMutex, Notify};

struct State {
    ownership: AsyncMutex<Ownership>,
    config: Mutex<Option<Config>>,
    renaming: AtomicBool,
    hiring: AtomicBool,
    host: Mutex<Option<Host>>,
    reading: Mutex<tray::Reading>,
    refresh: Arc<Notify>,
    quitting: AtomicBool,
    setting_up: AtomicBool,
    first_run_form: AtomicBool,
    invitations: Mutex<Vec<(invitations::Invitation, bool)>>,
    joining: AtomicBool,
    exit_allowed: AtomicBool,
}
static LAUNCH_SHOWN: AtomicBool = AtomicBool::new(false);
static NATIVE_APP: OnceLock<tauri::AppHandle> = OnceLock::new();

// Tao does not forward native Cmd-Q/Dock Quit to ExitRequested (tauri#13778).
// Add the missing delegate callback, retaining the standard menus and Tao's delegate.
// Cancel AppKit termination immediately; our shared async Quit path exits after cleanup.
unsafe extern "C-unwind" fn native_quit(
    _: &objc2::runtime::AnyObject,
    _: objc2::runtime::Sel,
    _: &objc2_app_kit::NSApplication,
) -> usize {
    if let Some(app) = NATIVE_APP.get() {
        request_quit(app);
    }
    0 // NSTerminateCancel
}
fn install_native_quit(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use objc2::{runtime::AnyObject, MainThreadMarker};
    let nsapp = objc2_app_kit::NSApplication::sharedApplication(
        MainThreadMarker::new().ok_or("Quit hook requires main thread")?,
    );
    let delegate = nsapp.delegate().ok_or("macOS app has no delegate")?;
    NATIVE_APP
        .set(app.clone())
        .map_err(|_| "Quit hook already installed")?;
    // Signature: NSUInteger, self, selector, NSApplication*. All live on the main thread.
    let installed = unsafe {
        objc2::ffi::class_addMethod(
            AnyObject::class((*delegate).as_ref()) as *const _ as *mut _,
            objc2::sel!(applicationShouldTerminate:),
            std::mem::transmute::<
                unsafe extern "C-unwind" fn(
                    &AnyObject,
                    objc2::runtime::Sel,
                    &objc2_app_kit::NSApplication,
                ) -> usize,
                objc2::runtime::Imp,
            >(native_quit),
            c"Q@:@".as_ptr(),
        )
    };
    if !installed.as_bool() {
        return Err("macOS delegate already handles Quit; review the Tauri integration".into());
    }
    Ok(())
}
/// The one place that names what `main` actually manages.
///
/// `.manage(state.clone())` stores an `Arc<State>`, so `app.state::<State>()` — the spelling a
/// reader reaches for first — finds NOTHING and Tauri panics, which aborts the process. It is not
/// a type error: `Manager::state::<T>()` is generic over any `T`, so it compiles cleanly and dies
/// on the first line of the command at runtime. That is exactly what shipped in `request_hire` on
/// 2026-09-14 and crashed the app the first time anyone pressed Hire.
///
/// Naming the managed type once makes the wrong spelling unspellable rather than merely corrected
/// in the two places it happened to appear.
fn app_state(app: &tauri::AppHandle) -> Arc<State> {
    app.state::<Arc<State>>().inner().clone()
}

fn alert(message: &str, confirm: bool) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSAlert;
    use objc2_foundation::NSString;
    let alert = NSAlert::new(MainThreadMarker::new().expect("native dialog on main thread"));
    alert.setMessageText(&NSString::from_str("Colophon"));
    alert.setInformativeText(&NSString::from_str(message));
    alert.addButtonWithTitle(&NSString::from_str(if confirm { "Cancel" } else { "OK" }));
    if confirm {
        alert.addButtonWithTitle(&NSString::from_str("Quit Colophon"));
    }
    alert.runModal() == if confirm { 1001 } else { 1000 }
}
fn baseline() -> butler::Result<(PathBuf, BTreeMap<String, String>)> {
    use std::ffi::CStr;
    let mut buffer = vec![0u8; 16384];
    let mut pw: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found = std::ptr::null_mut();
    let rc = unsafe {
        libc::getpwuid_r(
            libc::getuid(),
            &mut pw,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            &mut found,
        )
    };
    if rc != 0 || found.is_null() {
        return Err("cannot read macOS user account".into());
    }
    let home = unsafe { CStr::from_ptr(pw.pw_dir) }
        .to_str()
        .map_err(|e| e.to_string())?
        .to_owned();
    let home = first_run::home(PathBuf::from(home))?;
    let home = home.to_str().ok_or("home is not UTF-8")?.to_owned();
    let user = unsafe { CStr::from_ptr(pw.pw_name) }
        .to_str()
        .map_err(|e| e.to_string())?
        .to_owned();
    let len = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, std::ptr::null_mut(), 0) };
    if len == 0 {
        return Err("macOS did not supply TMPDIR".into());
    }
    let mut tmp = vec![0u8; len];
    unsafe {
        libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, tmp.as_mut_ptr().cast(), len);
    }
    let temp = CStr::from_bytes_until_nul(&tmp)
        .map_err(|e| e.to_string())?
        .to_str()
        .map_err(|e| e.to_string())?
        .to_owned();
    Ok((
        PathBuf::from(&home),
        BTreeMap::from([
            ("PATH".into(), "/usr/bin:/bin:/usr/sbin:/sbin".into()),
            ("HOME".into(), home),
            ("USER".into(), user),
            ("TMPDIR".into(), temp),
        ]),
    ))
}
fn icon(owed: bool) -> tauri::image::Image<'static> {
    tauri::image::Image::from_bytes(if owed {
        include_bytes!("../icons/owed.png")
    } else {
        include_bytes!("../icons/rest.png")
    })
    .expect("checked-in tray image")
}
fn install_view_menu(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // These are application shortcuts, so they belong in the menu bar, not paint()'s tray.
    // The locked Tauri version already supplies View / Full Screen. Extend that menu so
    // native Edit, Window, Services and Quit keep their usual behaviour.
    let menu = app.menu().ok_or("Application menu is missing")?;
    let view = menu
        .items()?
        .into_iter()
        .find_map(|item| match item {
            MenuItemKind::Submenu(submenu) if submenu.text().ok().as_deref() == Some("View") => {
                Some(submenu)
            }
            _ => None,
        })
        .ok_or("Tauri's default View menu is missing")?;
    view.insert_items(
        &[
            &MenuItem::with_id(app, "text-larger", "Larger Text", true, Some("Cmd+="))?,
            &MenuItem::with_id(
                app,
                "text-larger-equal",
                "Larger Text (=)",
                true,
                Some("Cmd+="),
            )?,
            &MenuItem::with_id(app, "text-smaller", "Smaller Text", true, Some("Cmd+-"))?,
            &MenuItem::with_id(app, "text-actual", "Actual Size", true, Some("Cmd+0"))?,
            &PredefinedMenuItem::separator(app)?,
        ],
        0,
    )?;
    let edit = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) if submenu.text().ok().as_deref() == Some("Edit") => Some(submenu),
        _ => None,
    }).ok_or("Tauri's default Edit menu is missing")?;
    edit.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "find-page", "Find…", true, Some("Cmd+F"))?,
        &MenuItem::with_id(app, "find-next", "Find Next", true, Some("Cmd+G"))?,
        &MenuItem::with_id(app, "find-previous", "Find Previous", true, Some("Cmd+Shift+G"))?,
    ])?;
    app.set_menu(menu)?;

    // Tauri's Accelerator parser accepts Equal but silently discards literal '+'. Give the
    // visible item AppKit's character equivalent directly; a hidden native alias accepts '='
    // without adding a fourth visible command or intercepting keys in the remote page.
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSString;
    let native = NSApplication::sharedApplication(
        MainThreadMarker::new().ok_or("View menu requires main thread")?,
    )
    .mainMenu()
    .ok_or("Application menu is missing")?
    .itemWithTitle(&NSString::from_str("View"))
    .and_then(|item| item.submenu())
    .ok_or("Native View menu is missing")?;
    native
        .itemWithTitle(&NSString::from_str("Larger Text"))
        .ok_or("Larger Text is missing")?
        .setKeyEquivalent(&NSString::from_str("+"));
    let alias = native
        .itemWithTitle(&NSString::from_str("Larger Text (=)"))
        .ok_or("Text size alias is missing")?;
    alias.setHidden(true);
    alias.setAllowsKeyEquivalentWhenHidden(true);
    Ok(())
}

fn change_text_size(app: &tauri::AppHandle, menu_id: &str) -> butler::Result<()> {
    let cfg = app
        .state::<Arc<State>>()
        .config
        .lock()
        .unwrap()
        .clone()
        .ok_or("The desktop configuration is not ready.")?;
    let current = text_zoom::TextZoom::read(&cfg)?;
    let Some(next) = current.changed(menu_id) else {
        return Ok(());
    };
    next.save(&cfg)?;
    // One device choice applies to every open window, including a second window; new windows
    // read the same file in open_window. Navigation keeps WKWebView's pageZoom on the webview.
    for win in app.webview_windows().values() {
        win.set_zoom(next.factor()).map_err(|e| {
            format!(
                "Text size was saved, but could not be applied to {}: {e}",
                win.label()
            )
        })?;
    }
    Ok(())
}

fn paint(app: &tauri::AppHandle, reading: &tray::Reading) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "library",
        "Library",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "rename",
        "Rename Current Record…",
        true,
        None::<&str>,
    )?)?;
    if let Some(count) = reading.count.filter(|n| *n > 0) {
        menu.append(&MenuItem::with_id(
            app,
            "owed",
            format!("{count} waiting on you"),
            true,
            None::<&str>,
        )?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "status",
        &reading.status,
        false,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Colophon",
        true,
        None::<&str>,
    )?)?;
    let tray = app.tray_by_id("colophon").expect("tray");
    tray.set_menu(Some(menu))?;
    tray.set_tooltip(Some(&reading.tooltip))?;
    tray.set_icon_with_as_template(Some(icon(reading.count.is_some_and(|n| n > 0))), true)?;
    Ok(())
}
fn open_external(url: &reqwest::Url) {
    match std::process::Command::new("/usr/bin/open")
        .arg(url.as_str())
        .spawn()
    {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(e) => eprintln!("external link: {e}"),
    }
}
fn open_window(app: &tauri::AppHandle, target: reqwest::Url) -> tauri::Result<()> {
    if app_state(app).quitting.load(Ordering::SeqCst) {
        return Ok(());
    }
    let zoom = app
        .state::<Arc<State>>()
        .config
        .lock()
        .unwrap()
        .as_ref()
        .map(text_zoom::TextZoom::read)
        .transpose()
        .unwrap_or_else(|e| {
            eprintln!("text size: {e}");
            None
        })
        .unwrap_or_default();
    if let Some(win) = app.get_webview_window("library") {
        // Same rule for the window that already exists: the record is what was asked for, and a
        // refused zoom must not swallow the navigation that was the point of the call.
        if let Err(e) = win.set_zoom(zoom.factor()) {
            eprintln!("text size: could not apply {} to the open window: {e}", zoom.factor());
        }
        win.navigate(target)?;
        win.show()?;
        win.set_focus()?;
        return Ok(());
    }
    let origin = target.clone();
    let other_origin = target.clone();
    let invitation_app = app.clone();
    let handle = app.clone();
    let win = WebviewWindowBuilder::new(app, "library", WebviewUrl::External(target))
        .title("Colophon")
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(14.0, 22.0))
        .initialization_script(format!(
            "window.colophonLaunchEnabled = {};\n{}\n{}",
            !LAUNCH_SHOWN.swap(true, Ordering::SeqCst),
            include_str!("launch-artwork.js"),
            include_str!("desktop-init.js")
        ))
        // WKWebView needs a handler to accept downloads. Keep its native Downloads-folder
        // destination and collision-safe filename; no separate file-saving implementation.
        .on_download(|_, _| true)
        .inner_size(1100.0, 800.0)
        .visible(false)
        .on_navigation(move |url| match tray::navigation(&origin, url) {
            tray::Navigation::Internal => true,
            tray::Navigation::External => {
                open_external(url);
                false
            }
            tray::Navigation::Deny => false,
            tray::Navigation::Invitation => { receive_invitation(&invitation_app, url); false },
        })
        .on_new_window(move |url, _| {
            match tray::navigation(&other_origin, &url) {
                tray::Navigation::Internal => {
                    let app = handle.clone();
                    let h = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Err(e) = open_window(&h, url) {
                            eprintln!("window: {e}");
                        }
                    });
                }
                tray::Navigation::External => open_external(&url),
                tray::Navigation::Deny => {}
                tray::Navigation::Invitation => receive_invitation(&handle, &url),
            }
            NewWindowResponse::Deny
        })
        .build()?;
    // THE WINDOW SHOWS EVEN IF THE SIZE CANNOT BE APPLIED. It is built hidden so a reader never
    // sees the page flash at the wrong size and resettle, which means every path from here to
    // `show()` is a path where a failure would leave the app running with no window at all —
    // indistinguishable, to the person who just launched it, from a crash. A refused zoom is
    // worth a line on stderr and the default size; it is not worth the window.
    if let Err(e) = win.set_zoom(zoom.factor()) {
        eprintln!("text size: could not apply {} to a new window: {e}", zoom.factor());
    }
    win.show()?;
    win.set_focus()?;
    Ok(())
}
/// The page collects the name; only this native door validates and moves the folder.
#[tauri::command]
async fn request_rename(app: tauri::AppHandle, name: String, confirmed: rename::Preview) -> butler::Result<serde_json::Value> {
    let state = app_state(&app);
    if state.quitting.load(Ordering::SeqCst) || state.renaming.swap(true, Ordering::SeqCst) {
        return Err("Another folder action is still in progress.".into());
    }
    let mut inspected = None;
    let result = async {
        let win = app.get_webview_window("library").ok_or("Open a record first.")?;
        let page = win.url().map_err(|e| e.to_string())?;
        let cfg = state.config.lock().unwrap().clone().ok_or("The host has not started.")?;
        let mut ownership = state.ownership.lock().await;
        if !ownership.owns_running_child()? { return Err("The app has no running host.".into()); }
        let host = ownership.host().cloned().ok_or("The host has not started.")?;
        let preview = rename::move_preview(&host, &page, false).await?;
        if confirmed != preview { return Err("The record or its links changed. Open Rename again.".into()); }
        let stamp = rename::stamp(&preview.path)?;
        inspected = Some((preview.path.clone(), stamp));
        let dest = rename::destination(&rename::held_root(&cfg), &preview, &name)?;
        let before = rename::rows(&host).await?;
        if win.url().map_err(|e| e.to_string())? != page { return Err("The open record changed. Open Rename again.".into()); }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        let prepare = format!("(() => {{ if (location.href !== {}) return false; const detail = {{ready:false,preserveDrafts:true}}; const allowed = dispatchEvent(new CustomEvent('colophon:prepare-rename', {{detail, cancelable:true}})); if (!allowed) document.body.inert = false; return detail.ready && allowed; }})()", serde_json::to_string(page.as_str()).unwrap());
        win.eval_with_callback(prepare, move |value| { if let Some(tx) = tx.lock().unwrap().take() { let _ = tx.send(value); } }).map_err(|e| e.to_string())?;
        let ready = tokio::time::timeout(Duration::from_secs(5), rx).await.map_err(|_| "The page did not answer; nothing was moved.")?.map_err(|e| e.to_string())?;
        if ready != "true" { return Err("An edit or upload is still finishing. Try Rename again in a moment.".into()); }
        rename::move_live(&cfg, &host, &preview, &dest, stamp).await?;
        let after = rename::rows(&host).await?;
        let row = after.iter().find(|row| row.path == dest).ok_or("Renamed, but the new folder is missing from the shelf. Reopen Colophon.")?;
        let mut target = rename::renamed_url(&host, row, &page)?;
        // The editor is staying mounted, so it keeps its seat and every other query parameter.
        target.set_query(page.query());
        state.refresh.notify_one();
        Ok(serde_json::json!({ "changes": rename::name_changes(&before, &after, &preview.path, &dest), "url": target.as_str() }))
    }.await;
    if result.is_err() && inspected.is_some_and(|(path, stamp)| rename::stamp(&path).ok() != Some(stamp)) {
        if let Some(win) = app.get_webview_window("library") {
            let _ = win.eval("dispatchEvent(new CustomEvent('colophon:frozen', {detail:{reason:'The folder moved, but its page could not reconnect.',remedy:'Reopen Colophon to continue.'}}))");
        }
    }
    state.renaming.store(false, Ordering::SeqCst);
    result
}

/// Hire a staff, on behalf of the reading page's own panel.
///
/// THE PAGE ASKS; THIS SIDE ACTS. Row 115 drew the whole sheet native, name field included. Row
/// 147 then ruled the other way for rename, after Julian asked for controls "entirely in app" that
/// "don't feel disjointed", and the same reasoning applies here more strongly: what a hired staff
/// EXECUTES is composed by the CLI from a fixed template and is never passed in from anywhere.
/// Naming a colleague is not naming an executable, so row 130's law — the desktop process is the
/// trusted door — is untouched by letting the page collect the name.
///
/// WHY THE DESKTOP SIDE AT ALL, THEN: this writes `runners.json` and the MCP config, and the
/// browser must never be able to. The capability in `capabilities/desktop-titlebar.json` admits
/// only the loopback library window; any other origin is refused by Tauri before this runs.
///
/// ONE CLI CALL, DELIBERATELY. `zettel staff hire` writes the runner entry, the MCP config and the
/// notebook itself, and refuses before writing anything when it cannot do all of it. That is what
/// spares this function the rollback `first_run::save` has to perform by hand — "Two CLI verbs
/// aren't a transaction."
#[tauri::command]
fn request_hire(app: tauri::AppHandle, name: String, runner: String, command: Option<String>, seat: Option<String>) {
    open_hire(&app, name, runner, command, seat);
}

fn run_hire(state: &State, name: &str, runner: &str, command: Option<&str>, seat: Option<&str>) -> std::result::Result<(), String> {
    let cfg = state
        .config
        .lock()
        .expect("config lock")
        .clone()
        .ok_or_else(|| "Colophon is still starting up.".to_string())?;
    // The CLI's refusals are written for a person to act on; keep them verbatim rather
    // than wrapping them in a sentence of our own.
    let mut args: Vec<&str> = vec!["staff", "hire", "--runner", runner];
    if let Some(command_name) = command.filter(|command_name| !command_name.is_empty()) {
        args.push("--command");
        args.push(command_name);
    }
    if let Some(target) = seat {
        args.push("--seat");
        args.push(target);
    }
    args.push("--");
    args.push(name);
    cfg.sidecar
        .run(&cfg.baseline, &args)
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
async fn request_mention_hire(app: tauri::AppHandle, name: String) -> std::result::Result<bool, String> {
    let state = app_state(&app);
    if state.quitting.load(Ordering::SeqCst) || state.hiring.swap(true, Ordering::SeqCst) {
        return Err("Another hire is still in progress.".into());
    }
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let shown = name.clone();
        app.run_on_main_thread(move || {
            use objc2::MainThreadMarker;
            use objc2_app_kit::NSAlert;
            use objc2_foundation::NSString;
            let alert = NSAlert::new(MainThreadMarker::new().expect("native hire on main thread"));
            alert.setMessageText(&NSString::from_str(&format!("Hire {shown}, running on Claude Code on this Mac?")));
            alert.setInformativeText(&NSString::from_str("Claude Code will start when you mention this agent."));
            alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            alert.addButtonWithTitle(&NSString::from_str("Hire"));
            let _ = tx.send(alert.runModal() == 1001);
        }).map_err(|error| error.to_string())?;
        if !rx.recv().map_err(|error| error.to_string())? { return Ok(false); }
        run_hire(&app_state(&app), &name, "claude", None, None)?;
        Ok(true)
    }).await.map_err(|error| error.to_string());
    state.hiring.store(false, Ordering::SeqCst);
    outcome?
}

/// The CLI validates the command name and resolves it in the person's login shell.
fn open_hire(app: &tauri::AppHandle, name: String, runner: String, command: Option<String>, seat: Option<String>) {
    let state = app_state(app);
    // One hire at a time: two concurrent writes to runners.json would race, and the second would
    // read the file before the first appended to it and drop that entry.
    if state.quitting.load(Ordering::SeqCst) || state.hiring.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_state(&app);
        let outcome = (|| -> std::result::Result<String, String> {
            run_hire(&state, &name, &runner, command.as_deref(), seat.as_deref())?;
            Ok(name.clone())
        })();

        match outcome {
            Ok(hired) => {
                // The staff page re-reads its roster every five seconds, so nothing here has to
                // repaint it. The event exists so the panel can close and stop saying "Hiring…".
                if let Some(win) = app.get_webview_window("library") {
                    let detail = serde_json::json!({ "name": hired });
                    let _ = win.eval(&format!(
                        "dispatchEvent(new CustomEvent('colophon:hired', {{detail: {detail}}}))"
                    ));
                }
            }
            Err(message) => {
                let shown = message.clone();
                let _ = app.run_on_main_thread(move || {
                    alert(&shown, false);
                });
                if let Some(win) = app.get_webview_window("library") {
                    let detail = serde_json::json!({ "reason": message });
                    let _ = win.eval(&format!(
                        "dispatchEvent(new CustomEvent('colophon:hire-refused', {{detail: {detail}}}))"
                    ));
                }
            }
        }
        state.hiring.store(false, Ordering::SeqCst);
    });
}

fn open_rename(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("library") {
        let _ = win.eval("dispatchEvent(new Event('colophon:show-rename'))");
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn request_trash(app: tauri::AppHandle, confirmed: rename::Preview) {
    open_record_move(&app, confirmed);
}

fn open_record_move(app: &tauri::AppHandle, confirmed: rename::Preview) {
    let state = app_state(app);
    if state.quitting.load(Ordering::SeqCst) || state.renaming.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut safe_to_resume = true;
        let result: butler::Result<()> = async {
            let win = app.get_webview_window("library").ok_or("Open a record first.")?;
            let page = win.url().map_err(|e| e.to_string())?;
            let mut cfg = state.config.lock().unwrap().clone().ok_or("The host has not started.")?;
            // Retain ownership through confirmation and restart, just as Quit does. The observer
            // cannot mistake our deliberate stop for a failed host, and Quit cannot race a move.
            let mut ownership = state.ownership.lock().await;
            if !ownership.owns_running_child()? { return Err("The app has no running host.".into()); }
            let host = ownership.host().cloned().ok_or("The host has not started.")?;
            let preview = rename::move_preview(&host, &page, true).await?;
            let stamp = rename::stamp(&preview.path)?;
            trash::validate(&cfg, &preview, stamp)?;
            if confirmed != preview { return Err("The record changed after confirmation. Open Move to Trash again.".into()); }
            if win.url().map_err(|e| e.to_string())? != page || rename::move_preview(&host, &page, true).await? != preview {
                return Err("The record or its links changed while confirming. Open the record menu and try again.".into());
            }
            let (tx, rx) = tokio::sync::oneshot::channel();
            let tx = Mutex::new(Some(tx));
            let prepare = format!("(() => {{ if (location.href !== {}) return false; const detail = {{ready:false}}; const allowed = dispatchEvent(new CustomEvent('colophon:prepare-rename', {{detail, cancelable:true}})); if (!allowed) document.body.inert = false; return detail.ready && allowed; }})()", serde_json::to_string(page.as_str()).unwrap());
            win.eval_with_callback(prepare, move |value| { if let Some(tx) = tx.lock().unwrap().take() { let _ = tx.send(value); } }).map_err(|e| e.to_string())?;
            let ready = tokio::time::timeout(Duration::from_secs(5), rx).await.map_err(|_| "The page did not answer; nothing was moved.")?.map_err(|e| e.to_string())?;
            if ready != "true" { return Err("Edits are still saving, an unsent reply draft remains, or the page is not ready. Finish or send your draft and try again.".into()); }
            // Stopping every path-bound writer before the move also stops sync and live seats.
            // Restart even when the move refuses; a collision must not leave the app offline.
            let moved = match ownership.stop().await {
                Ok(()) => trash::move_to_trash(&cfg, &preview, stamp).map(|_| ()),
                Err(e) => return Err(e),
            };
            if moved.is_err() && rename::stamp(&preview.path).ok() != Some(stamp) {
                safe_to_resume = false;
                return Err(moved.unwrap_err());
            }
            // Once the path has moved, an error must leave the old editor inert. Its queued
            // writes would still name the retired address; relaunch/reopen is the recovery.
            safe_to_resume = moved.is_err();
            cfg.restart_port = host.origin.port_or_known_default();
            let restarted = butler::launch(&butler::client(), &cfg, async || Ok(true)).await;
            let next = match restarted {
                Ok(Some(next)) => next,
                _ => return Err(format!("{} The host could not restart; relaunch Colophon.", if moved.is_ok() { "Moved to Trash.".to_string() } else { moved.unwrap_err() })),
            };
            *ownership = next;
            let host = ownership.host().cloned().ok_or("The host did not restart.")?;
            *state.host.lock().unwrap() = Some(host.clone());
            state.refresh.notify_one();
            if let Err(error) = moved {
                // The restarted host has a new epoch even when the folder stayed put.
                // Reload the drained page so its next edit does not carry the retired epoch.
                win.navigate(page.clone()).map_err(|e| e.to_string())?;
                return Err(error);
            }
            let after = rename::rows(&host).await?;
            let target = trash::next_url(&host, &after, &preview.path)?;
            win.navigate(target).map_err(|e| format!("Moved to Trash. Open Library to continue: {e}"))?;
            Ok(())
        }.await;
        if let Some(win) = app.get_webview_window("library") {
            if result.is_err() {
                // A FROZEN PAGE MUST SAY SO. `safe_to_resume` is false exactly when the folder
                // moved and the recovery really is reopen-or-relaunch — but until 2026-09-13 that
                // state was INVISIBLE: the page simply stopped accepting input, with no banner, no
                // cursor change and nothing in the window naming a reason. Julian hit it and
                // reported "I can't edit anything", then had to guess at the cause. An app that
                // freezes without explanation is indistinguishable from a broken one.
                //
                // So the page is told which of the two it is. Resumable, it comes straight back.
                // Not resumable, it stays inert — the old editor's queued writes would still name
                // a retired address — and says what happened and what to do about it.
                let script = if safe_to_resume {
                    "document.body.inert = false;".to_string()
                } else {
                    "(() => { document.body.inert = true;                       dispatchEvent(new CustomEvent('colophon:frozen', { detail: {                       reason: 'This record’s folder moved and its page is out of date.',                       remedy: 'Open Library from the Colophon menu to continue.' } })); })()"
                        .to_string()
                };
                let _ = win.eval(script);
            }
        }
        if let Err(message) = result {
            let _ = app.run_on_main_thread(move || {
                alert(&message, false);
            });
        }
        state.renaming.store(false, Ordering::SeqCst);
    });
}
fn request_quit(app: &tauri::AppHandle) {
    let state = app_state(app);
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    if state.setting_up.load(Ordering::SeqCst) {
        let _ = app.run_on_main_thread(|| {
            let mtm = objc2::MainThreadMarker::new().expect("native dialog on main thread");
            objc2_app_kit::NSApplication::sharedApplication(mtm).abortModal();
        });
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut ownership = state.ownership.lock().await;
        let warn = ownership.owns_running_child();
        let proceed = match warn {
            Ok(false) => true,
            Ok(true) => {
                let (tx, rx) = tokio::sync::oneshot::channel();
                let _ = app.run_on_main_thread(move || {
                    let _ = tx.send(alert(
                        "Staff will stop answering until Colophon runs again.",
                        true,
                    ));
                });
                rx.await.unwrap_or(false)
            }
            Err(e) => {
                let _ = app.run_on_main_thread(move || {
                    alert(&e, false);
                });
                false
            }
        };
        if proceed {
            let was_owner = matches!(*ownership, Ownership::Owner { .. });
            match ownership.stop().await {
                Ok(()) => {
                    eprintln!("quit stop_sent={was_owner}");
                    state.exit_allowed.store(true, Ordering::SeqCst);
                    app.exit(0);
                }
                Err(e) => {
                    let _ = app.run_on_main_thread(move || {
                        alert(&e, false);
                    });
                }
            }
        }
        state.quitting.store(false, Ordering::SeqCst);
    });
}
fn receive_invitation(app: &tauri::AppHandle, url: &reqwest::Url) {
    match invitations::Invitation::parse(url) {
        Ok(invitation) => {
            let state = app_state(app);
            if state.quitting.load(Ordering::SeqCst) { return; }
            let mut pending = state.invitations.lock().unwrap();
            if !pending.iter().any(|(i, _)| i.record_id == invitation.record_id && i.seat == invitation.seat) {
                pending.push((invitation, false));
            }
            drop(pending);
            if state.first_run_form.load(Ordering::SeqCst) {
                let form_state = state.clone();
                let _ = app.run_on_main_thread(move || {
                    if !form_state.first_run_form.load(Ordering::SeqCst) { return; }
                    use objc2::MainThreadMarker;
                    objc2_app_kit::NSApplication::sharedApplication(MainThreadMarker::new().unwrap()).abortModal();
                });
            }
            open_invitations(app);
        }
        Err(message) => {
            let _ = app.run_on_main_thread(move || { alert(&message, false); });
        }
    }
}

async fn prepare_first_run(app: &tauri::AppHandle, state: &Arc<State>, cfg: &Config) -> butler::Result<bool> {
    loop {
        if state.quitting.load(Ordering::SeqCst) { return Ok(false); }
        let settings = first_run::Settings::read(cfg)?;
        if !settings.needed() { return Ok(true); }
        let incoming = state.invitations.lock().unwrap().first().map(|(i, _)| i.clone());
        let shown = incoming.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let cfg = cfg.clone();
        let form_state = state.clone();
        state.setting_up.store(true, Ordering::SeqCst);
        app.run_on_main_thread(move || {
            let answer = match shown {
                Some(invitation) => if invitations::confirm(&invitation) {
                    first_run::save(&cfg, Some((settings.seat.as_deref().unwrap_or(&invitation.seat), &settings.folder)))
                } else { Ok(false) },
                None => {
                    // Recheck on the UI thread: an Opened event may precede this callback.
                    if !form_state.invitations.lock().unwrap().is_empty() { Ok(false) }
                    else {
                        form_state.first_run_form.store(true, Ordering::SeqCst);
                        let answer = first_run::sheet(&cfg, settings, &form_state.quitting);
                        form_state.first_run_form.store(false, Ordering::SeqCst);
                        answer
                    }
                },
            };
            let _ = tx.send(answer);
        }).map_err(|e| e.to_string())?;
        let answer = rx.await.map_err(|e| e.to_string());
        state.setting_up.store(false, Ordering::SeqCst);
        let accepted = answer??;
        if incoming.is_none() && !state.invitations.lock().unwrap().is_empty() { continue; }
        if accepted && incoming.is_some() {
            if let Some((_, confirmed)) = state.invitations.lock().unwrap().first_mut() { *confirmed = true; }
        }
        return Ok(accepted);
    }
}

fn open_invitations(app: &tauri::AppHandle) {
    let state = app_state(app);
    if state.host.lock().unwrap().is_none() || state.joining.swap(true, Ordering::SeqCst) { return; }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let pending = {
                let mut queue = state.invitations.lock().unwrap();
                if queue.is_empty() { state.joining.store(false, Ordering::SeqCst); return; }
                queue.remove(0)
            };
            let (invitation, confirmed) = pending;
            if state.quitting.load(Ordering::SeqCst) { continue; }
            let host = state.host.lock().unwrap().clone();
            let joined = match host {
                Some(ref host) => invitation.already_joined(host).await.unwrap_or(false),
                None => false,
            };
            if !confirmed && !joined {
                let (tx, rx) = tokio::sync::oneshot::channel();
                let shown = invitation.clone();
                let _ = app.run_on_main_thread(move || { let _ = tx.send(invitations::confirm(&shown)); });
                if !rx.await.unwrap_or(false) { continue; }
            }
            let result: butler::Result<()> = async {
                let host = state.host.lock().unwrap().clone().ok_or("Colophon is still starting.")?;
                let target = invitation.join(&host).await?;
                if state.quitting.load(Ordering::SeqCst) { return Ok(()); }
                updates::prepare_page(&app).await.map_err(|_| "Finish any upload, send or clear unsent replies, and wait for edits to save. Then open the invitation again.")?;
                let (tx, rx) = tokio::sync::oneshot::channel();
                let handle = app.clone();
                app.run_on_main_thread(move || { let _ = tx.send(open_window(&handle, target).map_err(|e| e.to_string())); }).map_err(|e| e.to_string())?;
                rx.await.map_err(|e| e.to_string())??;
                state.refresh.notify_one();
                Ok(())
            }.await;
            if let Err(message) = result {
                if let Some(win) = app.get_webview_window("library") {
                    let _ = win.eval("if (document.documentElement.dataset.colophonUpdating === 'true') { delete document.documentElement.dataset.colophonUpdating; document.body.inert = false; }");
                }
                let _ = app.run_on_main_thread(move || { alert(&message, false); });
            }
        }
    });
}

async fn observe(app: tauri::AppHandle, state: Arc<State>, config: butler::Result<Config>) {
    let http = butler::client();
    let mut startup = state.ownership.lock().await;
    let ownership = match &config {
        Ok(cfg) => match butler::launch(&http, cfg, async || {
            prepare_first_run(&app, &state, cfg).await
        })
        .await
        {
            Ok(Some(ownership)) => ownership,
            Ok(None) => {
                state.exit_allowed.store(true, Ordering::SeqCst);
                app.exit(0);
                return;
            }
            Err(e) => Ownership::None(e),
        },
        Err(e) => Ownership::None(e.clone()),
    };
    eprintln!("ownership={}", ownership.label());
    if let Ownership::None(reason) = &ownership {
        eprintln!("startup: {reason}");
    }
    *startup = ownership;
    drop(startup);
    let mut initial = true;
    let mut streams: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();
    let mut stream_origin = None;
    loop {
        let mut ownership = state.ownership.lock().await;
        let fresh = if initial {
            ownership.host().cloned().ok_or("no host".to_string())
        } else if let Some(host) = ownership.host() {
            butler::identity(&http, host.origin.clone()).await
        } else {
            Err("no owned host".into())
        };
        let host = fresh
            .and_then(|host| {
                ownership.update(host.clone())?;
                Ok(host)
            })
            .map_err(|e| eprintln!("identity: {e}"))
            .ok();
        if initial {
            if let Some(host) = &host {
                if state.invitations.lock().unwrap().is_empty() {
                    let h = app.clone();
                    let url = host.origin.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Err(e) = open_window(&h, url) {
                            alert(&e.to_string(), false);
                        }
                    });
                }
            } else if let Ownership::None(e) = &*ownership {
                let message = e.clone();
                let _ = app.run_on_main_thread(move || {
                    alert(&message, false);
                });
            }
        }
        *state.host.lock().unwrap() = host.clone();
        drop(ownership);
        if initial { open_invitations(&app); }
        if initial && host.is_some() && !cfg!(debug_assertions) {
            updates::check(&app, false);
        }
        let reading = match &host {
            Some(host) if host.identity.seat.is_none() => tray::Reading::unseated(host),
            Some(host) => {
                let mut url = host.origin.join("/.shelf/state").unwrap();
                url.query_pairs_mut()
                    .append_pair("as", host.identity.seat.as_deref().unwrap())
                    .append_pair("archived", "0");
                let result = async {
                    let response = http
                        .get(url)
                        .timeout(Duration::from_secs(60))
                        .send()
                        .await
                        .map_err(|e| e.to_string())?;
                    if response.status() != 200 {
                        return Err(format!("shelf HTTP {}", response.status()));
                    }
                    tray::Reading::from_wire(
                        host,
                        response.json().await.map_err(|e| e.to_string())?,
                    )
                }
                .await;
                result.unwrap_or_else(|e| {
                    eprintln!("shelf: {e}");
                    tray::Reading::failed(Some(host))
                })
            }
            None => tray::Reading::failed(None),
        };
        let changed = *state.reading.lock().unwrap() != reading;
        *state.reading.lock().unwrap() = reading.clone();
        if changed || initial {
            let h = app.clone();
            let r = reading.clone();
            let _ = app.run_on_main_thread(move || {
                if let Err(e) = paint(&h, &r) {
                    eprintln!("tray: {e}");
                }
            });
        }
        let origin = host.as_ref().map(|h| h.origin.clone());
        if origin != stream_origin {
            for (_, task) in streams.drain() {
                task.abort();
            }
            stream_origin = origin;
        }
        streams.retain(|name, task| {
            if reading.records.contains(name) {
                true
            } else {
                task.abort();
                false
            }
        });
        if let Some(host) = &host {
            for name in &reading.records {
                if streams.contains_key(name) {
                    continue;
                }
                let url = tray::events_url(host, name).unwrap();
                let http = http.clone();
                let refresh = state.refresh.clone();
                streams.insert(
                    name.clone(),
                    tokio::spawn(async move {
                        loop {
                            if let Ok(response) = http.get(url.clone()).send().await {
                                if response.status() == 200 {
                                    let mut body = response.bytes_stream();
                                    let mut pending = String::new();
                                    while let Some(Ok(bytes)) = body.next().await {
                                        pending.push_str(&String::from_utf8_lossy(&bytes));
                                        while let Some(end) = pending.find('\n') {
                                            let line = pending.drain(..=end).collect::<String>();
                                            if line.starts_with("event:") && !line.contains("hello")
                                            {
                                                refresh.notify_one();
                                            }
                                        }
                                        if pending.len() > 65536 {
                                            break;
                                        }
                                    }
                                }
                            }
                            tokio::time::sleep(Duration::from_secs(5)).await;
                        }
                    }),
                );
            }
        }
        initial = false;
        tokio::select! { _=tokio::time::sleep(Duration::from_secs(15))=>{}, _=state.refresh.notified()=>{tokio::time::sleep(Duration::from_millis(250)).await;} }
        // Quit retains the ownership lock across confirmation and shutdown.
    }
}
fn main() {
    let state = Arc::new(State {
        config: Mutex::new(None),
        renaming: AtomicBool::new(false),
        hiring: AtomicBool::new(false),
        ownership: AsyncMutex::new(Ownership::None("starting".into())),
        host: Mutex::new(None),
        reading: Mutex::new(tray::Reading::failed(None)),
        refresh: Arc::new(Notify::new()),
        quitting: AtomicBool::new(false),
        setting_up: AtomicBool::new(false),
        first_run_form: AtomicBool::new(false),
        invitations: Mutex::new(Vec::new()),
        joining: AtomicBool::new(false),
        exit_allowed: AtomicBool::new(false),
    });
    tauri::Builder::default()
        .manage(state.clone())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![request_trash, request_rename, request_hire, request_mention_hire])
        .on_menu_event(|app, event| {
            if matches!(event.id.as_ref(), "find-page" | "find-next" | "find-previous") {
                if let Some(win) = app.get_webview_window("library") {
                    let _ = win.eval(format!("dispatchEvent(new CustomEvent('colophon:find', {{detail:{}}}));", serde_json::to_string(event.id.as_ref()).unwrap()));
                }
            }
            if event.id.as_ref() == "check-updates" {
                updates::check(app, true);
            }
            if matches!(
                event.id.as_ref(),
                "text-larger" | "text-larger-equal" | "text-smaller" | "text-actual"
            ) {
                if let Err(message) = change_text_size(app, event.id.as_ref()) {
                    alert(&message, false);
                }
            }
        })
        .setup(move |app| {
            install_native_quit(app.handle())?;
            install_view_menu(app.handle())?;
            updates::install_menu(app.handle())?;
            let config = baseline().and_then(|(home, env)| {
                let executable = std::env::current_exe().map_err(|e| e.to_string())?;
                let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
                // Checkout override is debug-only and never enters the child's environment.
                #[cfg(debug_assertions)]
                let dev = std::env::var_os("COLOPHON_SIDECAR_DIR").map(PathBuf::from);
                #[cfg(not(debug_assertions))]
                let dev: Option<PathBuf> = None;
                let sidecar = butler::Sidecar::resolve(&executable, &resources, dev.as_deref())?;
                Config::load(&home, env, sidecar).map(|mut cfg| {
                    cfg.restart_port = std::env::var("COLOPHON_RESTART_PORT")
                        .ok().and_then(|v| v.parse().ok()).filter(|p| *p > 0);
                    std::env::remove_var("COLOPHON_RESTART_PORT");
                    cfg
                })
            });
            *state.config.lock().unwrap() = config.as_ref().ok().cloned();
            let wake = state.refresh.clone();
            TrayIconBuilder::with_id("colophon")
                .icon(icon(false))
                .icon_as_template(true)
                .tooltip("Colophon isn't reachable")
                .on_tray_icon_event(move |_, event| {
                    if matches!(event, tauri::tray::TrayIconEvent::Click { .. }) {
                        wake.notify_one();
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => request_quit(app),
                    "rename" => open_rename(app),
                    "library" | "owed" => {
                        let state = app.state::<Arc<State>>();
                        let target = if event.id.as_ref() == "owed" {
                            state.reading.lock().unwrap().first.clone()
                        } else {
                            state
                                .host
                                .lock()
                                .unwrap()
                                .as_ref()
                                .map(|h| h.origin.clone())
                        };
                        if let Some(url) = target {
                            if let Err(e) = open_window(app, url) {
                                alert(&e.to_string(), false);
                            }
                        } else {
                            state.refresh.notify_one();
                        }
                    }
                    _ => {}
                })
                .build(app)?;
            paint(app.handle(), &tray::Reading::failed(None))?;
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(observe(app_handle, state.clone(), config));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Colophon app")
        .run(|app, event| match event {
            tauri::RunEvent::Opened { urls } => {
                for url in urls { receive_invitation(app, &url); }
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                if !app
                    .state::<Arc<State>>()
                    .exit_allowed
                    .load(Ordering::SeqCst)
                {
                    api.prevent_exit();
                    request_quit(app);
                }
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } => {
                api.prevent_close();
                if let Some(win) = app.get_webview_window(&label) {
                    let _ = win.hide();
                }
            }
            _ => {}
        });
}
