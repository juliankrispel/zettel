//! Native-only updater. The reading page can veto departure, never choose an artifact or key.
use crate::{app_state, butler};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{MenuItem, MenuItemKind},
    Manager,
};
use tauri_plugin_updater::UpdaterExt;

static CHECKING: AtomicBool = AtomicBool::new(false);
const UNSENT_REPLY: &str = "You have an unsent reply. Send or clear it before updating Colophon.";

pub fn install_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let Some(MenuItemKind::Submenu(menu)) = app
        .menu()
        .and_then(|m| m.items().ok())
        .and_then(|m| m.into_iter().next())
    {
        menu.insert(
            &MenuItem::with_id(
                app,
                "check-updates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            1,
        )?;
    }
    Ok(())
}

async fn dialog(app: &tauri::AppHandle, message: String, action: Option<&'static str>) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let _ = app.run_on_main_thread(move || {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSAlert;
        use objc2_foundation::NSString;
        let alert = NSAlert::new(MainThreadMarker::new().expect("dialog on main thread"));
        alert.setMessageText(&NSString::from_str("Colophon Updates"));
        alert.setInformativeText(&NSString::from_str(&message));
        alert.addButtonWithTitle(&NSString::from_str(action.unwrap_or("OK")));
        if action.is_some() {
            alert.addButtonWithTitle(&NSString::from_str("Later"));
        }
        let _ = tx.send(alert.runModal() == 1000);
    });
    rx.await.unwrap_or(false)
}

// Rename already has the save gate, draft vetoes and reading-position persistence. Updating
// leaves the same page behind, so use that exact gate. A missing/old page must fail closed.
pub(crate) async fn prepare_page(app: &tauri::AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window("library") else {
        return Ok(());
    };
    let page = serde_json::to_string(win.url().map_err(|e| e.to_string())?.as_str()).unwrap();
    for _ in 0..50 {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = Mutex::new(Some(tx));
        win.eval_with_callback(
            format!("({})({page})", include_str!("prepare-update.js")),
            move |value| {
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(value);
                }
            },
        )
        .map_err(|e| e.to_string())?;
        let response = tokio::time::timeout(Duration::from_secs(2), rx)
            .await
            .map_err(|_| "The reading page did not answer.")?
            .map_err(|e| e.to_string())?;
        match response.as_str() {
            "true" => return Ok(()),
            "\"unsent-reply\"" => return Err(UNSENT_REPLY.into()),
            _ => {}
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("Your page is not ready to restart. Finish any upload, send or clear unsent replies, and wait for edits to save. Then choose Check for Updates again.".into())
}

fn status(app: &tauri::AppHandle, text: &str, enabled: bool) {
    if let Some(MenuItemKind::MenuItem(item)) =
        app.menu().and_then(|m| m.items().ok()).and_then(|items| {
            items.into_iter().find_map(|item| match item {
                MenuItemKind::Submenu(menu) => menu.get("check-updates"),
                _ => None,
            })
        })
    {
        let _ = item.set_text(text);
        let _ = item.set_enabled(enabled);
    }
}

pub fn check(app: &tauri::AppHandle, manual: bool) {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    status(app, "Checking for Updates…", false);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = run(&app, manual).await;
        if let Err(error) = result {
            eprintln!("updater: {error}");
            if manual {
                dialog(&app, format!("Could not update Colophon.\n\n{error}"), None).await;
            }
        }
        CHECKING.store(false, Ordering::SeqCst);
        status(&app, "Check for Updates…", true);
    });
}

async fn run(app: &tauri::AppHandle, manual: bool) -> Result<(), String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else {
        if manual {
            dialog(
                app,
                format!("Colophon {} is up to date.", app.package_info().version),
                None,
            )
            .await;
        }
        return Ok(());
    };
    if !dialog(app, format!("Colophon {} is available.\n\n{}\n\nThe app and its staff will restart after your edits are saved.", update.version, update.body.as_deref().unwrap_or("")), Some("Download Update")).await { return Ok(()); }
    // Download and verify while the host remains alive. Installation must never see unchecked bytes.
    update.timeout = Some(Duration::from_secs(600));
    status(app, "Downloading Update…", false);
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(e) => {
            dialog(
                app,
                format!("The update could not be downloaded or verified.\n\n{e}"),
                None,
            )
            .await;
            return Ok(());
        }
    };
    if !dialog(
        app,
        format!("Colophon {} is ready to install.", update.version),
        Some("Update and Restart"),
    )
    .await
    {
        return Ok(());
    }
    let state = app_state(app);
    if state.renaming.load(Ordering::SeqCst)
        || state.hiring.load(Ordering::SeqCst)
        || state.setting_up.load(Ordering::SeqCst)
        || state.quitting.swap(true, Ordering::SeqCst)
    {
        dialog(
            app,
            "Another app action is in progress. Try updating again when it finishes.".into(),
            None,
        )
        .await;
        return Ok(());
    }
    status(app, "Preparing to Restart…", false);
    let mut ownership = state.ownership.lock().await;
    let mut stopped = false;
    let result: Result<(), String> = async {
        prepare_page(app).await?;
        let mut cfg = state
            .config
            .lock()
            .unwrap()
            .clone()
            .ok_or("The host is not ready.")?;
        cfg.restart_port = ownership
            .host()
            .and_then(|h| h.origin.port_or_known_default());
        ownership.owns_running_child()?;
        stopped = true;
        ownership.stop().await?;
        status(app, "Installing Update…", false);
        let installed = update.install(bytes).map_err(|e| e.to_string());
        if installed.is_ok() {
            if let Some(port) = cfg.restart_port {
                std::env::set_var("COLOPHON_RESTART_PORT", port.to_string());
            }
            state.exit_allowed.store(true, Ordering::SeqCst);
            app.restart();
        }
        // Installation failed: the old page cannot write using the stopped host's epoch.
        // Recover the host and reload only after the departure gate proved all drafts durable.
        *ownership = butler::launch(&butler::client(), &cfg, async || Ok(true))
            .await?
            .ok_or("The host could not restart. Relaunch Colophon.")?;
        *state.host.lock().unwrap() = ownership.host().cloned();
        if let Some(win) = app.get_webview_window("library") {
            win.reload().map_err(|e| e.to_string())?;
        }
        state.refresh.notify_one();
        stopped = false;
        installed
    }
    .await;
    state.quitting.store(false, Ordering::SeqCst);
    if let Err(error) = result {
        if let Some(win) = app.get_webview_window("library") {
            let script = if stopped {
                "dispatchEvent(new CustomEvent('colophon:frozen', {detail:{reason:'The update did not finish.',remedy:'Relaunch Colophon to reconnect to your saved records.'}}))"
            } else {
                "if (document.documentElement.dataset.colophonUpdating === 'true') { delete document.documentElement.dataset.colophonUpdating; document.body.inert = false; }"
            };
            let _ = win.eval(script);
        }
        if error == UNSENT_REPLY {
            if dialog(app, error, Some("Show reply")).await {
                if let Some(win) = app.get_webview_window("library") {
                    let _ = win.eval("dispatchEvent(new Event('colophon:show-unsent-reply'))");
                }
            }
        } else {
            dialog(
                app,
                format!("The update was not completed.\n\n{error}"),
                None,
            )
            .await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        io::{Read, Write},
        net::TcpListener,
        process::Command,
        time::Duration,
    };
    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tauri_plugin_updater::UpdaterExt;

    // Exercises Tauri's actual network, signature verification and macOS archive installer.
    // Keys are disposable test keys; the private key was discarded after signing this fixture.
    #[tokio::test]
    async fn signed_update_replaces_app_and_sidecar_and_rejects_tampering() {
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": include_str!("../tests/updater/public.key").trim(),
                "dangerousInsecureTransportProtocol": true
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let directory = tempfile::tempdir().unwrap();
        let installed = directory.path().join("Colophon.app");
        fs::create_dir_all(installed.join("Contents/MacOS")).unwrap();
        let executable = installed.join("Contents/MacOS/Colophon");
        fs::write(&executable, b"old app").unwrap();
        let record = directory.path().join("record.txt");
        fs::write(&record, b"unsynced but durable record").unwrap();
        let archive = include_bytes!("../tests/updater/Colophon.app.tar.gz");
        let signature = include_str!("../tests/updater/Colophon.app.tar.gz.sig").trim();
        for scenario in [
            "current",
            "missing-platform",
            "bad-signature",
            "tampered",
            "valid",
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let manifest = serde_json::json!({
                "version": if scenario == "current" {"0.0.0"} else {"9.0.0"},
                "notes":"test update",
                "platforms":{if scenario == "missing-platform" {"windows-x86_64"} else {"darwin-aarch64"}:{
                    "url":format!("{origin}/app.tar.gz"),
                    "signature":if scenario == "bad-signature" {"broken"} else {signature}
                }}
            }).to_string();
            let requests = if ["current", "missing-platform"].contains(&scenario) {
                1
            } else {
                2
            };
            let server = std::thread::spawn(move || {
                for index in 0..requests {
                    let (mut socket, _) = listener.accept().unwrap();
                    socket
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut request = [0; 4096];
                    socket.read(&mut request).unwrap();
                    let body = if index == 0 {
                        manifest.as_bytes()
                    } else if scenario == "tampered" {
                        b"tampered bytes"
                    } else {
                        archive.as_slice()
                    };
                    write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .unwrap();
                    socket.write_all(body).unwrap();
                }
            });
            let checked = app
                .updater_builder()
                .executable_path(&executable)
                .target("darwin-aarch64")
                .endpoints(vec![format!("{origin}/latest.json").parse().unwrap()])
                .unwrap()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap()
                .check()
                .await;
            if scenario == "current" {
                assert!(checked.unwrap().is_none());
            } else if scenario == "missing-platform" {
                assert!(checked.is_err());
            } else {
                let update = checked.unwrap().unwrap();
                let bytes = update.download(|_, _| {}, || {}).await;
                if scenario != "valid" {
                    assert!(bytes.is_err(), "{scenario}");
                    assert_eq!(fs::read(&executable).unwrap(), b"old app");
                } else {
                    update.install(bytes.unwrap()).unwrap();
                    assert_eq!(
                        Command::new(&executable).output().unwrap().stdout,
                        b"updated-9.0.0\n"
                    );
                    assert_eq!(
                        Command::new(installed.join("Contents/MacOS/node"))
                            .output()
                            .unwrap()
                            .stdout,
                        b"updated-9.0.0\n"
                    );
                    assert_eq!(
                        fs::read(installed.join("Contents/Resources/zettel-dist/zettel.js"))
                            .unwrap(),
                        b"updated host 9.0.0\n"
                    );
                    assert_eq!(fs::read(&record).unwrap(), b"unsynced but durable record");
                }
            }
            server.join().unwrap();
        }
    }
    #[tokio::test]
    #[ignore = "set COLOPHON_RELEASE_ARCHIVE to a final signed release archive"]
    async fn release_archive_verifies_with_the_shipped_public_key() {
        let archive = std::path::PathBuf::from(
            std::env::var_os("COLOPHON_RELEASE_ARCHIVE").expect("release archive path"),
        );
        let bytes = fs::read(&archive).unwrap();
        let signature = fs::read_to_string(format!("{}.sig", archive.display())).unwrap();
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": config["plugins"]["updater"]["pubkey"],
                "dangerousInsecureTransportProtocol": true
            }),
        );
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let directory = tempfile::tempdir().unwrap();
        let executable = directory
            .path()
            .join("Colophon.app/Contents/MacOS/Colophon");
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        fs::write(&executable, b"old app").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let manifest = serde_json::json!({"version":config["version"], "platforms":{
            "darwin-aarch64":{"url":format!("{origin}/app.tar.gz"),"signature":signature.trim()}
        }})
        .to_string();
        let expected = bytes.clone();
        let server = std::thread::spawn(move || {
            for body in [manifest.as_bytes(), bytes.as_slice()] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 4096];
                socket.read(&mut request).unwrap();
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                socket.write_all(body).unwrap();
            }
        });
        let update = app
            .updater_builder()
            .executable_path(&executable)
            .target("darwin-aarch64")
            .endpoints(vec![format!("{origin}/latest.json").parse().unwrap()])
            .unwrap()
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap()
            .check()
            .await
            .unwrap()
            .unwrap();
        let downloaded = update.download(|_, _| {}, || {}).await.unwrap();
        server.join().unwrap();
        assert_eq!(downloaded, expected);
        update.install(downloaded).unwrap();
        let contents = executable.parent().unwrap().parent().unwrap();
        let version = Command::new(contents.join("MacOS/node"))
            .arg(contents.join("Resources/zettel-dist/zettel.js"))
            .arg("--version")
            .output()
            .unwrap();
        assert!(
            version.status.success(),
            "{}",
            String::from_utf8_lossy(&version.stderr)
        );
        assert!(String::from_utf8_lossy(&version.stdout).starts_with("zettel "));
        println!(
            "Installed release host: {}",
            String::from_utf8_lossy(&version.stdout).trim()
        );
    }
}
