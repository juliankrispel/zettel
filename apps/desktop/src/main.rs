mod butler;
mod first_run;
#[cfg(test)]
mod tests;
mod tray;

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
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    LogicalPosition, Manager, TitleBarStyle, WebviewUrl, WebviewWindowBuilder,
};
use tokio::sync::{Mutex as AsyncMutex, Notify};

struct State {
    ownership: AsyncMutex<Ownership>,
    host: Mutex<Option<Host>>,
    reading: Mutex<tray::Reading>,
    refresh: Arc<Notify>,
    quitting: AtomicBool,
    setting_up: AtomicBool,
    exit_allowed: AtomicBool,
}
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
fn paint(app: &tauri::AppHandle, reading: &tray::Reading) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "library",
        "Library",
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
    if let Some(win) = app.get_webview_window("library") {
        win.navigate(target)?;
        win.show()?;
        win.set_focus()?;
        return Ok(());
    }
    let origin = target.clone();
    let other_origin = target.clone();
    let handle = app.clone();
    let win = WebviewWindowBuilder::new(app, "library", WebviewUrl::External(target))
        .title("Colophon")
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(14.0, 22.0))
        .initialization_script(include_str!("desktop-init.js"))
        .inner_size(1100.0, 800.0)
        .on_navigation(move |url| match tray::navigation(&origin, url) {
            tray::Navigation::Internal => true,
            tray::Navigation::External => {
                open_external(url);
                false
            }
            tray::Navigation::Deny => false,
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
            }
            NewWindowResponse::Deny
        })
        .build()?;
    win.set_focus()?;
    Ok(())
}
fn request_quit(app: &tauri::AppHandle) {
    let state = app.state::<Arc<State>>().inner().clone();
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
async fn observe(app: tauri::AppHandle, state: Arc<State>, config: butler::Result<Config>) {
    let http = butler::client();
    let mut startup = state.ownership.lock().await;
    let ownership = match &config {
        Ok(cfg) => match butler::launch(&http, cfg, async || {
            let settings = first_run::Settings::read(cfg)?;
            if !settings.needed() {
                return Ok(true);
            }
            let (tx, rx) = tokio::sync::oneshot::channel();
            let cfg = cfg.clone();
            let form_state = state.clone();
            state.setting_up.store(true, Ordering::SeqCst);
            let dispatched = app.run_on_main_thread(move || {
                let _ = tx.send(first_run::sheet(&cfg, settings, &form_state.quitting));
            });
            let answer = match dispatched {
                Ok(()) => rx.await.map_err(|e| e.to_string()),
                Err(e) => Err(e.to_string()),
            };
            state.setting_up.store(false, Ordering::SeqCst);
            answer?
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
            match &config {
                Ok(cfg) => butler::discover(&http, cfg)
                    .await
                    .and_then(|h| h.ok_or("no host".into())),
                Err(e) => Err(e.clone()),
            }
        };
        let host = fresh.as_ref().ok().cloned();
        if let Some(h) = &host {
            if let Err(e) = ownership.update(h.clone()) {
                eprintln!("identity: {e}");
            }
        }
        if initial {
            if let Some(host) = &host {
                let h = app.clone();
                let url = host.origin.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Err(e) = open_window(&h, url) {
                        alert(&e.to_string(), false);
                    }
                });
            } else if let Ownership::None(e) = &*ownership {
                let message = e.clone();
                let _ = app.run_on_main_thread(move || {
                    alert(&message, false);
                });
            }
        }
        *state.host.lock().unwrap() = host.clone();
        drop(ownership);
        let reading = match &host {
            Some(host) if host.identity.seat.is_none() => tray::Reading::unseated(host),
            Some(host) => {
                let mut url = host.origin.join("/.shelf/state").unwrap();
                url.query_pairs_mut()
                    .append_pair("as", host.identity.seat.as_deref().unwrap());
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
        ownership: AsyncMutex::new(Ownership::None("starting".into())),
        host: Mutex::new(None),
        reading: Mutex::new(tray::Reading::failed(None)),
        refresh: Arc::new(Notify::new()),
        quitting: AtomicBool::new(false),
        setting_up: AtomicBool::new(false),
        exit_allowed: AtomicBool::new(false),
    });
    tauri::Builder::default()
        .manage(state.clone())
        .setup(move |app| {
            install_native_quit(app.handle())?;
            let config = baseline().and_then(|(home, env)| {
                let executable = std::env::current_exe().map_err(|e| e.to_string())?;
                let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
                // Checkout override is debug-only and never enters the child's environment.
                #[cfg(debug_assertions)]
                let dev = std::env::var_os("COLOPHON_SIDECAR_DIR").map(PathBuf::from);
                #[cfg(not(debug_assertions))]
                let dev: Option<PathBuf> = None;
                let sidecar = butler::Sidecar::resolve(&executable, &resources, dev.as_deref())?;
                Config::load(&home, env, sidecar)
            });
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
