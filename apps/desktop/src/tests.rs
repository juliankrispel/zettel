use super::*;
use crate::butler::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    time::Instant,
};
use tempfile::TempDir;

/// AN ID THE PROTOCOL ACTUALLY EMITS, copied from a live held record on 2026-09-13
/// (`GET /<record>/rename-preview`). It is `sha256(founding bytes)` in base64url: 43 characters
/// over `[A-Za-z0-9_-]`, no padding.
///
/// THE FIXTURE USED TO BE `"a".repeat(64)`, which matched the guard's wrong belief that an id is
/// 64 hex digits. Every test passed and every REAL record was refused, because the fixture and
/// the guard were wrong in the same direction. A fabricated fixture can only ever test the shape
/// you already believe in.
const REAL_RECORD_ID: &str = "T-EZbFAX3DgjD9Bzu6QCqni-sGTuH4Q62pZv2fUw67o";

#[test]
fn text_size_walks_the_specified_ladder_and_stops_at_both_ends() {
    let mut zoom = text_zoom::TextZoom::default();
    assert_eq!(zoom.factor(), 1.0);
    for expected in [1.15, 1.25, 1.5, 1.75, 2.0, 2.0] {
        assert_eq!(
            zoom.changed("text-larger"),
            zoom.changed("text-larger-equal")
        );
        zoom = zoom.changed("text-larger").unwrap();
        assert_eq!(zoom.factor(), expected);
        assert_eq!(zoom.changed("text-actual").unwrap().factor(), 1.0);
    }
    for expected in [1.75, 1.5, 1.25, 1.15, 1.0, 0.85, 0.75, 0.75] {
        zoom = zoom.changed("text-smaller").unwrap();
        assert_eq!(zoom.factor(), expected);
        assert_eq!(zoom.changed("text-actual").unwrap().factor(), 1.0);
    }
    assert_eq!(zoom.changed("rename"), None);
}

#[test]
fn text_size_roundtrips_beside_the_identity_the_bundled_cli_actually_writes() {
    let (_tmp, mut cfg) = cfg();
    cfg.baseline.retain(|k, _| !k.starts_with("COLOPHON_TEST_"));
    cfg.sidecar = Sidecar::resolve(
        &PathBuf::from("/unused/Colophon"),
        &PathBuf::from("/unused/resources"),
        Some(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("sidecar")),
    )
    .unwrap();
    let held = rename::held_root(&cfg);
    first_run::save(&cfg, Some(("text-size-human", &held))).unwrap();
    let dir = first_run::config_dir(&cfg);
    let identity = fs::read(dir.join("identity.json")).unwrap();
    let roots = fs::read(dir.join("roots.json")).unwrap();
    let path = dir.join("text-zoom.json");
    assert_eq!(text_zoom::TextZoom::read(&cfg).unwrap().factor(), 1.0);
    assert!(!path.exists());
    for expected in [1.15, 1.25, 1.5] {
        let next = text_zoom::TextZoom::read(&cfg)
            .unwrap()
            .changed("text-larger")
            .unwrap();
        next.save(&cfg).unwrap();
        // Read the writer's actual bytes with serde, then reconstruct from disk as another
        // window or process does. No handcrafted preference fixture agrees with our parser.
        assert_eq!(
            serde_json::from_slice::<f64>(&fs::read(&path).unwrap()).unwrap(),
            expected
        );
        assert_eq!(
            text_zoom::TextZoom::read(&cfg.clone()).unwrap().factor(),
            expected
        );
    }
    text_zoom::TextZoom::read(&cfg)
        .unwrap()
        .changed("text-actual")
        .unwrap()
        .save(&cfg)
        .unwrap();
    assert_eq!(text_zoom::TextZoom::read(&cfg).unwrap().factor(), 1.0);
    assert_eq!(fs::read(dir.join("identity.json")).unwrap(), identity);
    assert_eq!(fs::read(dir.join("roots.json")).unwrap(), roots);
    assert_eq!(fs::read_dir(&held).unwrap().count(), 0);
}

#[test]
fn text_size_recovers_invalid_values_and_reports_io_failures_without_losing_bytes() {
    let (_tmp, cfg) = cfg();
    let dir = first_run::config_dir(&cfg);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("text-zoom.json");
    for invalid in [
        "", "null", "{}", "\"1.5\"", "NaN", "1e999", "0", "-1", "0.9", "3",
    ] {
        fs::write(&path, invalid).unwrap();
        assert_eq!(
            text_zoom::TextZoom::read(&cfg).unwrap().factor(),
            1.0,
            "{invalid}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
    }
    text_zoom::TextZoom::default().save(&cfg).unwrap();
    let before = fs::read(&path).unwrap();
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&temporary, b"another pending write").unwrap();
    assert!(text_zoom::TextZoom::default()
        .changed("text-larger")
        .unwrap()
        .save(&cfg)
        .is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(fs::read(&temporary).unwrap(), b"another pending write");
    fs::remove_file(&temporary).unwrap();
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(text_zoom::TextZoom::read(&cfg).is_err());
    assert!(text_zoom::TextZoom::default().save(&cfg).is_err());
    assert!(path.is_dir());
    assert!(!temporary.exists());
}

#[test]
fn record_ids_are_base64url_sha256_not_hex() {
    assert!(rename::is_record_id(REAL_RECORD_ID));
    assert_eq!(REAL_RECORD_ID.len(), 43);
    // The shape the guard used to demand. No record has ever had it.
    assert!(!rename::is_record_id(&"a".repeat(64)));
    assert!(!rename::is_record_id(""));
    assert!(!rename::is_record_id(&"a".repeat(42)));
    // base64url has no `+`, `/` or `=`; a standard-base64 id is not one of ours.
    assert!(!rename::is_record_id("T+EZbFAX3DgjD9Bzu6QCqni/sGTuH4Q62pZv2fUw67o="));
}

#[test]
fn desktop_titlebar_is_attached_and_grants_only_loopback_window_controls() {
    let source = include_str!("main.rs");
    for call in [
        ".title(\"Colophon\")",
        ".title_bar_style(TitleBarStyle::Overlay)",
        ".hidden_title(true)",
        ".traffic_light_position(LogicalPosition::new(14.0, 22.0))",
        "include_str!(\"desktop-init.js\")",
        "include_str!(\"launch-artwork.js\")",
        "!LAUNCH_SHOWN.swap(true, Ordering::SeqCst)",
    ] {
        assert!(
            source.contains(call),
            "missing window configuration: {call}"
        );
    }
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(
        config["app"]["security"]["capabilities"],
        serde_json::json!(["desktop-titlebar"])
    );
    let capability: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/desktop-titlebar.json")).unwrap();
    assert_eq!(capability["identifier"], "desktop-titlebar");
    assert_eq!(capability["local"], false);
    assert_eq!(capability["windows"], serde_json::json!(["library"]));
    assert_eq!(
        capability["remote"]["urls"],
        serde_json::json!(["http://127.0.0.1:*/*"])
    );
    let pattern = capability["remote"]["urls"][0]
        .as_str()
        .unwrap()
        .parse::<tauri::utils::acl::RemoteUrlPattern>()
        .unwrap();
    for (url, allowed) in [
        ("http://127.0.0.1:9388/", true),
        ("http://127.0.0.1:49152/record/zoom/?as=julian#thread", true),
        ("https://example.com/record/zoom/", false),
        ("http://127.0.0.1.example.com:9388/", false),
        ("http://192.168.1.1:9388/", false),
    ] {
        assert_eq!(pattern.test(&url.parse().unwrap()), allowed, "{url}");
    }
    // THE WHOLE LIST, PINNED. What the loopback page may reach is a security decision, so it is
    // enumerated rather than sampled: a permission added by accident fails here before it ships.
    //
    // `allow-request-rename` and `allow-request-trash` are the app's own commands (declared in
    // `build.rs`, autogenerated into `permissions/`). Both let the page ASK for an act only this
    // process may perform: moving a record's folder. Neither carries authority — every validation
    // stays on this side. This list is ENUMERATED rather than sampled so a permission added by
    // accident fails here before it ships. `allow-request-hire` and
    // `allow-request-mention-hire` were removed with the hiring door on 2026-09-27 (board row 180):
    // a permission for a command that no longer exists is a door standing open onto nothing.
    assert_eq!(
        capability["permissions"],
        serde_json::json!([
            "core:window:allow-start-dragging",
            "core:window:allow-internal-toggle-maximize",
            "allow-request-rename",
            "allow-request-trash"
        ])
    );
}

fn cfg() -> (TempDir, Config) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let baseline = BTreeMap::from([
        ("COLOPHON_TEST_ROOT".into(), root.display().to_string()),
        ("COLOPHON_TEST_PORT".into(), port.to_string()),
        ("PATH".into(), "/usr/bin:/bin:/usr/sbin:/sbin".into()),
        ("HOME".into(), root.display().to_string()),
        ("USER".into(), "fixture".into()),
        ("TMPDIR".into(), root.display().to_string()),
    ]);
    // Record what the fake Node receives, then exec the existing Rust fake server at the same PID.
    use std::os::unix::fs::PermissionsExt;
    let executable = std::env::current_exe().unwrap();
    let quoted = executable.to_str().unwrap().replace('\'', "'\"'\"'");
    fs::write(root.join("node"), format!(
        "#!/bin/sh\nprintf '%s\\n' \"$0\" \"$@\" > \"$COLOPHON_TEST_ROOT/argv\"\nexec /usr/bin/env -u PWD -u SHLVL '{quoted}' --exact tests::fake_process --nocapture\n"
    )).unwrap();
    fs::set_permissions(root.join("node"), fs::Permissions::from_mode(0o755)).unwrap();
    fs::write(root.join("zettel.js"), "// fake bundled entry").unwrap();
    let cfg = Config {
        sidecar: Sidecar {
            node: root.join("node"),
            entry: root.join("zettel.js"),
        },
        log: root.join("fake.log"),
        baseline,
        note: root.join("server.json"),
        lock: root.join("startup.lock"),
        port,
        restart_port: None,
    };
    (tmp, cfg)
}
fn facts(pid: u32) -> serde_json::Value {
    serde_json::json!({"protocol":6,"pid":pid,"epoch":format!("epoch-{pid}"),"version":"0.98.0","seat":"julian","roots":[],"documents":[],"unreachableRoots":[],"rootsProblem":null})
}

// The adoption fixture intentionally exits before its successor; the parent test stops that successor.
#[allow(clippy::zombie_processes)]
#[test]
fn fake_process() {
    let Ok(root) = std::env::var("COLOPHON_TEST_ROOT") else {
        return;
    };
    let root = PathBuf::from(root);
    if std::env::var("COLOPHON_TEST_EXIT").is_ok() {
        std::process::exit(1);
    }
    if std::env::var("COLOPHON_TEST_ADOPT").is_ok() {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::fake_process", "--nocapture"])
            .env_remove("COLOPHON_TEST_ADOPT")
            .spawn()
            .unwrap();
        while !root.join("server.json").exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
        return;
    }
    let port = std::env::var("COLOPHON_TEST_PORT").unwrap();
    let socket = TcpListener::bind(format!("127.0.0.1:{port}")).unwrap();
    let receipt = serde_json::json!({"argv":fs::read_to_string(root.join("argv")).unwrap().lines().collect::<Vec<_>>(),"cwd":std::env::current_dir().unwrap(),"env":std::env::vars().collect::<BTreeMap<_,_>>()});
    fs::write(
        root.join(format!("spawn-{}.json", std::process::id())),
        receipt.to_string(),
    )
    .unwrap();
    fs::write(root.join("server.json"),serde_json::json!({"port":port.parse::<u16>().unwrap(),"pid":std::process::id(),"epoch":format!("epoch-{}",std::process::id())}).to_string()).unwrap();
    for mut stream in socket.incoming().flatten() {
        let mut request = [0u8; 4096];
        let count = stream.read(&mut request).unwrap_or(0);
        if count == 0 {
            continue;
        }
        let request = String::from_utf8_lossy(&request[..count]);
        if request.starts_with("POST /.well-known/zettel/stop ") {
            let mut receipt = fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(root.join(format!("stop-{}", std::process::id())))
                .unwrap();
            writeln!(receipt, "{}", request.lines().next().unwrap()).unwrap();
            let mode = std::env::var("COLOPHON_TEST_STOP").unwrap_or_default();
            if mode == "hang" {
                std::thread::sleep(Duration::from_secs(20));
                continue;
            }
            let mut body = serde_json::json!({"stopping":true,"pid":std::process::id(),"epoch":format!("epoch-{}",std::process::id())});
            if mode == "mismatch" {
                body["epoch"] = "another-host".into();
            }
            let body = body.to_string();
            let status = if mode == "refuse" {
                "404 Not Found"
            } else {
                "200 OK"
            };
            write!(stream,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            drop(stream);
            if !mode.is_empty() && mode != "delay" {
                continue;
            }
            // Keep the listener open after acknowledging to prove launch waits for release.
            if mode == "delay" {
                std::thread::sleep(Duration::from_millis(300));
            }
            return;
        }
        if std::env::var("COLOPHON_TEST_HANG").is_ok() {
            std::thread::sleep(Duration::from_secs(20));
            continue;
        }
        let body = if std::env::var("COLOPHON_TEST_FOREIGN").is_ok() {
            "{}".into()
        } else {
            {
                let mut value = facts(std::process::id());
                if std::env::var("COLOPHON_TEST_PROTOCOL").is_ok() {
                    value["protocol"] = 99.into();
                }
                value.to_string()
            }
        };
        let _=write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
    }
}
async fn ready(http: &reqwest::Client, cfg: &Config) -> Host {
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(Some(h)) = discover(http, cfg).await {
            return h;
        }
        assert!(Instant::now() < end, "fake readiness");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}
fn spawn_count(tmp: &TempDir) -> usize {
    fs::read_dir(tmp.path())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("spawn-"))
        .count()
}

#[tokio::test(flavor = "multi_thread")]
async fn takeover_posts_once_waits_for_release_then_owns_bundled_child() {
    let (tmp, mut cfg) = cfg();
    let http = client();
    cfg.baseline
        .insert("COLOPHON_TEST_STOP".into(), "delay".into());
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    ready(&http, &cfg).await;
    // The live handshake, not a discovery PID, authorizes the stop door.
    fs::remove_file(&cfg.note).unwrap();
    cfg.baseline.remove("COLOPHON_TEST_STOP");
    let start = Instant::now();
    let mut owner = launch(&http, &cfg).await;
    let elapsed = start.elapsed();
    assert_eq!(owner.label(), "owner");
    assert_ne!(owner.host().unwrap().identity.pid, fake.id());
    owner.stop().await.unwrap();
    assert!(
        fake.wait().unwrap().success(),
        "host must stop itself, not receive a signal"
    );
    assert!(elapsed >= Duration::from_millis(300));
    assert_eq!(
        fs::read_to_string(tmp.path().join(format!("stop-{}", fake.id()))).unwrap(),
        "POST /.well-known/zettel/stop HTTP/1.1\n"
    );
    assert_eq!(spawn_count(&tmp), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_takeover_names_holder_and_never_competes_or_signals() {
    for mode in ["ignore", "refuse", "mismatch", "hang"] {
        let (tmp, mut cfg) = cfg();
        cfg.baseline
            .insert("COLOPHON_TEST_STOP".into(), mode.into());
        let http = client();
        let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
        ready(&http, &cfg).await;
        let start = Instant::now();
        let result = launch(&http, &cfg).await;
        let elapsed = start.elapsed();
        let running = fake.try_wait().unwrap().is_none();
        fake.kill().unwrap();
        fake.wait().unwrap();
        let Ownership::None(reason) = result else {
            panic!("failed stop must refuse")
        };
        assert!(reason.contains(&format!("pid {}", fake.id())), "{reason}");
        assert!(reason.contains("version 0.98.0"), "{reason}");
        assert!(reason.contains("stay in the menu bar"), "{reason}");
        if mode == "ignore" {
            assert!(reason.contains("port is still held"), "{reason}");
        }
        if mode == "ignore" || mode == "hang" {
            assert!(elapsed >= Duration::from_secs(10));
            assert!(elapsed < Duration::from_secs(13));
        }
        assert!(running, "must not signal the discovered PID");
        assert_eq!(spawn_count(&tmp), 1);
        assert_eq!(
            fs::read_to_string(tmp.path().join(format!("stop-{}", fake.id()))).unwrap(),
            "POST /.well-known/zettel/stop HTTP/1.1\n"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn owner_uses_baseline_and_stops_only_its_child() {
    let (tmp, cfg) = cfg();
    let http = client();
    let mut owner = launch(&http, &cfg).await;
    assert_eq!(owner.label(), "owner");
    let pid = owner.host().unwrap().identity.pid;
    let mut raw: serde_json::Value =
        serde_json::from_slice(&fs::read(tmp.path().join(format!("spawn-{pid}.json"))).unwrap())
            .unwrap();
    // CoreFoundation initialises this itself before the test entrypoint; it was not inherited.
    raw["env"]
        .as_object_mut()
        .unwrap()
        .remove("__CF_USER_TEXT_ENCODING");
    let still_ready = identity(&http, owner.host().unwrap().origin.clone())
        .await
        .unwrap()
        .identity
        .pid;
    owner.stop().await.unwrap();
    assert_eq!(
        PathBuf::from(raw["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        PathBuf::from("/")
    );
    assert_eq!(raw["env"], serde_json::json!(cfg.baseline));
    assert_eq!(still_ready, pid);
    assert!(!alive(pid));
    assert_eq!(spawn_count(&tmp), 1);
}
#[tokio::test(flavor = "multi_thread")]
async fn simultaneous_instances_serialize_takeover_and_never_attach_to_replacement() {
    let (tmp, cfg) = cfg();
    let http = client();
    let (mut a, mut b) = tokio::join!(launch(&http, &cfg), launch(&http, &cfg));
    assert_eq!(spawn_count(&tmp), 2);
    assert_eq!(a.label(), "owner");
    assert_eq!(b.label(), "owner");
    if a.owns_running_child().unwrap() {
        std::mem::swap(&mut a, &mut b);
    }
    assert!(!a.owns_running_child().unwrap());
    assert!(b.owns_running_child().unwrap());
    let pid = b.host().unwrap().identity.pid;
    assert!(a.update(b.host().unwrap().clone()).is_err());
    assert!(a.host().is_none());
    a.stop().await.unwrap();
    assert!(alive(pid));
    // An unexpected identity must never be published, even while our child remains alive.
    let mut wrong = b.host().unwrap().clone();
    wrong.identity.epoch = "unexpected".into();
    assert!(b.update(wrong).is_err());
    assert!(b.owns_running_child().unwrap());
    b.stop().await.unwrap();
    let mut successor = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    let fresh = ready(&http, &cfg).await;
    assert!(b.update(fresh).is_err());
    assert_eq!(b.label(), "none");
    b.stop().await.unwrap();
    assert!(alive(successor.id()));
    successor.kill().unwrap();
    successor.wait().unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn none_refuses_foreign_live_pid_and_startup_exit() {
    let (tmp, mut cfg) = cfg();
    let http = client();
    cfg.baseline
        .insert("COLOPHON_TEST_FOREIGN".into(), "1".into());
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    while !cfg.note.exists() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut none = launch(&http, &cfg).await;
    assert_eq!(none.label(), "none");
    none.stop().await.unwrap();
    assert!(alive(fake.id()));
    assert_eq!(spawn_count(&tmp), 1);
    assert!(!tmp.path().join(format!("stop-{}", fake.id())).exists());
    fake.kill().unwrap();
    fake.wait().unwrap();
    cfg.baseline.remove("COLOPHON_TEST_FOREIGN");
    cfg.baseline.insert("COLOPHON_TEST_EXIT".into(), "1".into());
    assert_eq!(launch(&http, &cfg).await.label(), "none");
    fs::write(
        &cfg.note,
        serde_json::json!({"port":cfg.port,"pid":std::process::id()}).to_string(),
    )
    .unwrap();
    assert_eq!(launch(&http, &cfg).await.label(), "none");
    assert_eq!(spawn_count(&tmp), 1);
}
#[tokio::test(flavor = "multi_thread")]
async fn timeout_is_ten_seconds_and_never_spawns_over_live_host() {
    let (tmp, mut cfg) = cfg();
    cfg.baseline.insert("COLOPHON_TEST_HANG".into(), "1".into());
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    while !cfg.note.exists() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let start = Instant::now();
    assert_eq!(launch(&client(), &cfg).await.label(), "none");
    assert!(start.elapsed() >= Duration::from_secs(10));
    assert!(start.elapsed() < Duration::from_secs(13));
    assert_eq!(spawn_count(&tmp), 1);
    assert!(alive(fake.id()));
    fake.kill().unwrap();
    fake.wait().unwrap();
}
#[test]
fn tray_uses_all_rows_presence_does_not_hide_debt_and_copy_is_pinned() {
    let host = Host {
        origin: reqwest::Url::parse("http://127.0.0.1:9388/").unwrap(),
        identity: serde_json::from_value(facts(7)).unwrap(),
    };
    let read = tray::Reading::from_wire(
        &host,
        serde_json::json!({"states":[
            {"record":"a/b ?","reason":{"rule":"here"},"owed":{"count":2,"counterpart":"agent/a"}},
            {"record":"c","owed":{"count":1,"counterpart":"agent/b"}},
            {"record":"unknown","owed":null}
        ]}),
    )
    .unwrap();
    assert_eq!(read.count, Some(3));
    assert_eq!(read.tooltip, "3 waiting on you");
    assert_eq!(
        read.first.unwrap().as_str(),
        "http://127.0.0.1:9388/a/b%20%3F/zoom/?as=julian"
    );
    assert_eq!(tray::sentence(Some(0)), "Nothing waiting on you");
    assert_eq!(tray::sentence(None), "Colophon isn't reachable");
    assert_eq!(tray::Reading::unseated(&host).tooltip, "No seat chosen");
    assert!(
        tray::Reading::from_wire(&host, serde_json::json!({"states":[{"record":"old-host"}]}))
            .is_err()
    );
    assert!(tray::record_url(&host, "../escape").is_err());
    assert!(matches!(
        tray::navigation(&host.origin, &host.origin.join("x").unwrap()),
        tray::Navigation::Internal
    ));
    assert!(matches!(
        tray::navigation(
            &host.origin,
            &reqwest::Url::parse("https://example.com").unwrap()
        ),
        tray::Navigation::External
    ));
    assert!(matches!(
        tray::navigation(&host.origin, &reqwest::Url::parse("file:///tmp/x").unwrap()),
        tray::Navigation::Deny
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_adopting_launcher_does_not_confer_ownership() {
    let (_tmp, mut cfg) = cfg();
    cfg.baseline
        .insert("COLOPHON_TEST_ADOPT".into(), "1".into());
    let http = client();
    let mut refused = launch(&http, &cfg).await;
    assert_eq!(refused.label(), "none");
    assert!(refused.host().is_none());
    let host = ready(&http, &cfg).await;
    refused.stop().await.unwrap();
    assert!(alive(host.identity.pid));
    // Ask the fixture to stop itself too; no signal based on a discovery PID, even in tests.
    http.post(host.origin.join("/.well-known/zettel/stop").unwrap())
        .send()
        .await
        .unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn protocol_mismatch_refuses_without_spawning() {
    let (tmp, mut cfg) = cfg();
    cfg.baseline
        .insert("COLOPHON_TEST_PROTOCOL".into(), "1".into());
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    while !cfg.note.exists() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let result = launch(&client(), &cfg).await;
    fake.kill().unwrap();
    fake.wait().unwrap();
    assert_eq!(result.label(), "none");
    assert_eq!(spawn_count(&tmp), 1);
}
#[test]
fn sse_is_anonymous_and_failed_or_zero_reads_remove_the_waiting_target() {
    let host = Host {
        origin: reqwest::Url::parse("http://127.0.0.1:9388/").unwrap(),
        identity: serde_json::from_value(facts(7)).unwrap(),
    };
    assert_eq!(
        tray::events_url(&host, "a/b ?").unwrap().as_str(),
        "http://127.0.0.1:9388/a/b%20%3F/events"
    );
    let zero = tray::Reading::from_wire(&host, serde_json::json!({"states":[]})).unwrap();
    assert_eq!(zero.count, Some(0));
    assert!(zero.first.is_none());
    let failed = tray::Reading::failed(Some(&host));
    assert!(failed.count.is_none());
    assert!(failed.first.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn missing_sidecar_names_its_path() {
    let (tmp, mut cfg) = cfg();
    let missing = tmp.path().join("missing-node");
    cfg.sidecar.node = missing.clone();
    let result = launch(&client(), &cfg).await;
    match result {
        Ownership::None(reason) => assert!(reason.contains(missing.to_str().unwrap()), "{reason}"),
        _ => panic!("missing sidecar must refuse"),
    }
    assert_eq!(spawn_count(&tmp), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn spawned_argv_is_the_bundled_pair() {
    let (tmp, cfg) = cfg();
    let mut owner = launch(&client(), &cfg).await;
    assert_eq!(owner.label(), "owner");
    let pid = owner.host().unwrap().identity.pid;
    let receipt: serde_json::Value =
        serde_json::from_slice(&fs::read(tmp.path().join(format!("spawn-{pid}.json"))).unwrap())
            .unwrap();
    owner.stop().await.unwrap();
    assert_eq!(
        receipt["argv"],
        serde_json::json!([
            tmp.path().join("node"),
            tmp.path().join("zettel.js"),
            "serve",
            "--no-browser"
        ])
    );
}

// Optional real-runtime receipt: isolated HOME/port and a fixture record, no live user host.
// Save the sheet's answers through the bundled CLI, then prove its host carries the global
// seat and reaches the front door and shell. Native interaction stays a controller GUI gate.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "run sidecar/build.sh and dev-build.sh first"]
async fn bundled_sidecar_reaches_front_door() {
    let (tmp, fixture) = cfg();
    let library = tmp.path().join("library");
    fs::create_dir_all(&library).unwrap();
    let contents = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/Colophon.app/Contents");
    let sidecar = Sidecar::resolve(
        &contents.join("MacOS/Colophon"),
        &contents.join("Resources"),
        None,
    )
    .unwrap();
    let mut env = fixture.baseline;
    env.retain(|key, _| !key.starts_with("COLOPHON_TEST_"));
    fs::create_dir_all(tmp.path().join(".config/zettel")).unwrap();
    fs::write(
        tmp.path().join(".config/zettel/serve.json"),
        serde_json::json!({"port":fixture.port}).to_string(),
    )
    .unwrap();
    let cfg = Config::load(tmp.path(), env, sidecar).unwrap();
    assert!(first_run::Settings::read(&cfg).unwrap().needed());
    first_run::save(&cfg, Some(("first-run-human", &library))).unwrap();
    assert!(!first_run::Settings::read(&cfg).unwrap().needed());
    // One record, born through the BUNDLED CLI under the same baseline the child gets, so the
    // served page below proves the static shell travelled inside the app and not from PATH.
    let born = std::process::Command::new(&cfg.sidecar.node)
        .arg(&cfg.sidecar.entry)
        .args(["--agent", "fixture/sidecar", "init"])
        .arg(library.join("probe.zettel"))
        .current_dir("/")
        .env_clear()
        .envs(&cfg.baseline)
        .output()
        .unwrap();
    assert!(
        born.status.success(),
        "bundled init: {}{}",
        String::from_utf8_lossy(&born.stdout),
        String::from_utf8_lossy(&born.stderr)
    );
    let http = client();
    let mut owner = launch(&http, &cfg).await;
    if let Ownership::None(reason) = &owner {
        panic!(
            "{reason}: {}",
            fs::read_to_string(&cfg.log).unwrap_or_default()
        );
    }
    assert_eq!(owner.label(), "owner");
    let host = owner.host().unwrap().clone();
    let ps = std::process::Command::new("/bin/ps")
        .args([
            "-p",
            &host.identity.pid.to_string(),
            "-o",
            "pid=,ppid=,command=",
        ])
        .output();
    let command = match ps {
        Ok(output) if output.status.success() => {
            Some(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        result => {
            eprintln!("process inspection unavailable: {result:?}");
            None
        }
    };
    eprintln!("bundled child: {command:?}");
    // Keep all assertions after stop, so a failed HTTP receipt still cleans up the child.
    let front = http
        .get(host.origin.clone())
        .header("Accept", "text/html")
        .send()
        .await;
    let shell = http
        .get(host.origin.join("/probe/dist/bundle.js").unwrap())
        .send()
        .await;
    let cwd = std::process::Command::new("/usr/sbin/lsof")
        .args([
            "-a",
            "-p",
            &host.identity.pid.to_string(),
            "-d",
            "cwd",
            "-Fn",
        ])
        .output();
    eprintln!("bundled cwd inspection: {cwd:?}");
    owner.stop().await.unwrap();
    assert_eq!(host.identity.seat.as_deref(), Some("first-run-human"));
    if let Some(command) = command {
        assert!(command.contains(&format!(
            "{} {} serve --no-browser",
            cfg.sidecar.node.display(),
            cfg.sidecar.entry.display()
        )));
    }
    let front = front.unwrap();
    eprintln!("front door HTTP {}", front.status());
    assert!(front.status().is_success() || front.status().is_redirection());
    let body = front.text().await.unwrap();
    assert!(!body.contains("choose a seat first"));
    let shell = shell.unwrap();
    eprintln!("shell bundle HTTP {}", shell.status());
    assert!(shell.status().is_success());
    assert!(!alive(host.identity.pid));
}

// Existing ownership fixtures deliberately bypass the first-run form.
async fn launch(http: &reqwest::Client, cfg: &Config) -> Ownership {
    match butler::launch(http, cfg, async || Ok(true)).await {
        Ok(Some(owner)) => owner,
        Ok(None) => panic!("unexpected cancellation"),
        Err(e) => Ownership::None(e),
    }
}

#[test]
fn first_run_reads_global_identity_and_roots_never_record_seats() {
    let (tmp, cfg) = cfg();
    let dir = tmp.path().join(".config/zettel");
    fs::create_dir_all(&dir).unwrap();
    assert!(first_run::Settings::read(&cfg).unwrap().needed());
    fs::write(dir.join("seats.json"), r#"{"/record":{"seat":"someone"}}"#).unwrap();
    assert!(first_run::Settings::read(&cfg).unwrap().seat.is_none());
    fs::write(dir.join("roots.json"), r#"["/library",null,""]"#).unwrap();
    assert!(first_run::Settings::read(&cfg).unwrap().needed()); // seat missing
    fs::write(dir.join("identity.json"), r#"{"seat":"human"}"#).unwrap();
    assert!(!first_run::Settings::read(&cfg).unwrap().needed());
    fs::write(dir.join("roots.json"), "[]").unwrap();
    let settings = first_run::Settings::read(&cfg).unwrap();
    assert!(settings.needed()); // roots missing
    assert_eq!(settings.folder, tmp.path().join(".local/share/zettel/held"));
    fs::write(dir.join("roots.json"), "broken").unwrap();
    assert!(first_run::Settings::read(&cfg).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn live_host_bypasses_first_run_and_cancel_never_spawns_or_saves() {
    let (tmp, cfg) = cfg();
    let http = client();
    assert!(
        butler::launch(&http, &cfg, async || first_run::save(&cfg, None))
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(spawn_count(&tmp), 0);
    assert!(!tmp.path().join(".config").exists());
    assert!(!tmp.path().join(".local").exists());
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    ready(&http, &cfg).await;
    let owner = butler::launch(&http, &cfg, async || {
        panic!("a live host must bypass settings and the sheet")
    })
    .await;
    assert!(fake.wait().unwrap().success());
    let mut owner = owner.unwrap().unwrap();
    assert_eq!(owner.label(), "owner");
    owner.stop().await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn host_appearing_during_first_run_is_taken_over_after_preparation() {
    let (tmp, cfg) = cfg();
    let http = client();
    let mut fake = None;
    let owner = butler::launch(&http, &cfg, async || {
        assert_eq!(spawn_count(&tmp), 0);
        fake = Some(cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap());
        ready(&http, &cfg).await;
        Ok(true)
    })
    .await;
    let mut owner = owner.unwrap().unwrap();
    assert_eq!(owner.label(), "owner");
    owner.stop().await.unwrap();
    assert!(fake.as_mut().unwrap().wait().unwrap().success());
    assert_eq!(spawn_count(&tmp), 2);
}

#[test]
fn setup_cli_commands_use_absolute_bundled_paths_baseline_and_root_cwd() {
    let (_tmp, cfg) = cfg();
    for args in [
        vec!["seat", "--global", "--", "human"],
        vec!["roots", "add", "--", "/records with spaces"],
    ] {
        let command = cfg.sidecar.command(&cfg.baseline, &args).unwrap();
        assert_eq!(command.get_program(), cfg.sidecar.node.as_os_str());
        let argv: Vec<_> = command.get_args().collect();
        assert_eq!(argv[0], cfg.sidecar.entry.as_os_str());
        assert_eq!(
            argv[1..],
            args.iter().map(std::ffi::OsStr::new).collect::<Vec<_>>()
        );
        assert_eq!(command.get_current_dir(), Some(std::path::Path::new("/")));
        assert_eq!(
            command
                .get_envs()
                .map(|(k, v)| (
                    k.to_str().unwrap().to_owned(),
                    v.unwrap().to_str().unwrap().to_owned()
                ))
                .collect::<BTreeMap<_, _>>(),
            cfg.baseline
        );
    }
    let relative = Sidecar {
        node: "node".into(),
        entry: cfg.sidecar.entry.clone(),
    };
    assert!(relative
        .command(&cfg.baseline, &["seat", "--global"])
        .is_err());
}

#[test]
fn bundled_cli_setup_roundtrip_refusal_verbatim_and_cancel_after_failure() {
    let (tmp, mut cfg) = cfg();
    cfg.baseline.retain(|k, _| !k.starts_with("COLOPHON_TEST_"));
    cfg.sidecar = Sidecar::resolve(
        &PathBuf::from("/unused/Colophon"),
        &PathBuf::from("/unused/resources"),
        Some(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("sidecar")),
    )
    .unwrap();
    let folder = tmp.path().join(".local/share/zettel/held");
    for name in ["Not A Seat", "agent/session", "--help", ""] {
        let expected = cfg
            .sidecar
            .command(&cfg.baseline, &["seat", "--global", "--", name])
            .unwrap()
            .output()
            .unwrap();
        assert!(!expected.status.success());
        let error = first_run::save(&cfg, Some((name, &folder))).unwrap_err();
        assert_eq!(error, String::from_utf8(expected.stderr).unwrap());
        assert!(!folder.exists());
        assert!(!tmp.path().join(".config/zettel/identity.json").exists());
    }
    assert!(!first_run::save(&cfg, None).unwrap());
    assert!(first_run::save(&cfg, Some(("first-run-human", &folder))).unwrap());
    assert!(!first_run::Settings::read(&cfg).unwrap().needed());
    let original = fs::read(tmp.path().join(".config/zettel/identity.json")).unwrap();
    let error =
        first_run::save(&cfg, Some(("changed-human", &folder.join("overlap")))).unwrap_err();
    assert!(error.contains("already inside"));
    assert!(!first_run::save(&cfg, None).unwrap());
    assert_eq!(
        fs::read(tmp.path().join(".config/zettel/identity.json")).unwrap(),
        original
    );
}

#[test]
fn home_override_is_debug_only_and_keeps_child_environment_clean() {
    let source = include_str!("first_run.rs");
    assert!(source.contains(
        "#[cfg(debug_assertions)]\n    if let Some(value) = std::env::var_os(\"COLOPHON_HOME\")"
    ));
    // Run in a subprocess, avoiding process-global environment mutation in parallel tests.
    if std::env::var_os("COLOPHON_HOME_TEST").is_some() {
        let (home, env) = baseline().unwrap();
        #[cfg(debug_assertions)]
        assert_eq!(home, PathBuf::from("/tmp/colophon-first-run-test"));
        #[cfg(not(debug_assertions))]
        assert_ne!(home, PathBuf::from("/tmp/colophon-first-run-test"));
        assert_eq!(env["HOME"], home.to_str().unwrap());
        assert_eq!(
            env.keys().map(String::as_str).collect::<Vec<_>>(),
            ["HOME", "PATH", "TMPDIR", "USER"]
        );
        return;
    }
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "tests::home_override_is_debug_only_and_keeps_child_environment_clean",
        ])
        .env("COLOPHON_HOME_TEST", "1")
        .env("COLOPHON_HOME", "/tmp/colophon-first-run-test")
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
}

fn rename_fixture() -> (TempDir, PathBuf, rename::Preview) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let source = root.join("insulin.zettel");
    fs::create_dir_all(source.join("txns/julian")).unwrap();
    fs::write(source.join("base.json"), b"base bytes\n").unwrap();
    fs::write(source.join("txns/julian/1.json"), b"immutable founding bytes\n").unwrap();
    let preview = rename::Preview { name: "insulin".into(), path: source, record_id: REAL_RECORD_ID.into(), linking_records: 3 };
    (tmp, root, preview)
}

#[test]
fn folder_rename_moves_every_byte_and_refuses_replacement_even_after_preflight() {
    let (_tmp, root, preview) = rename_fixture();
    let dest = rename::destination(&root, &preview, "insulin-notes").unwrap();
    let stamp = rename::stamp(&preview.path).unwrap();
    fs::create_dir(&dest).unwrap();
    assert!(rename::move_folder(&preview.path, &dest, stamp).is_err());
    assert!(preview.path.is_dir());
    fs::remove_dir(&dest).unwrap();
    rename::move_folder(&preview.path, &dest, stamp).unwrap();
    assert!(!preview.path.exists());
    assert_eq!(rename::stamp(&dest).unwrap(), stamp);
    assert_eq!(fs::read(dest.join("base.json")).unwrap(), b"base bytes\n");
    assert_eq!(fs::read(dest.join("txns/julian/1.json")).unwrap(), b"immutable founding bytes\n");
}

#[test]
fn rename_refuses_path_escape_unsigned_symlinks_and_changed_source() {
    let (_tmp, root, mut preview) = rename_fixture();
    for name in ["", " ", "a/b", "..", ".hidden", "a\\b", "x\n", "[x]", "x.zettel", "insulin"] {
        assert!(rename::destination(&root, &preview, name).is_err(), "{name:?}");
    }
    let dest = root.join("dangling.zettel");
    std::os::unix::fs::symlink(root.join("absent"), &dest).unwrap();
    assert!(rename::destination(&root, &preview, "dangling").is_err());
    let outside = TempDir::new().unwrap();
    assert!(rename::destination(outside.path(), &preview, "new").is_err());
    preview.record_id.clear();
    assert!(rename::destination(&root, &preview, "new").is_err());
    assert!(rename::move_folder(&preview.path, &root.join("new.zettel"), (0, 0)).is_err());
    assert!(preview.path.exists());
    assert!(!root.join("new.zettel").exists());
}

#[test]
fn renamed_address_uses_the_shelf_name_and_new_seat_preserving_the_reading_level() {
    let host = Host { origin: "http://127.0.0.1:9388/".parse().unwrap(), identity: serde_json::from_value(facts(1)).unwrap() };
    let row = rename::Row { name: "notes/insulin study".into(), path: "/unused".into(), seat: Some("julian".into()), active: None };
    let old = "http://127.0.0.1:9388/insulin/zoom/?as=old-seat#c/123".parse().unwrap();
    assert_eq!(rename::renamed_url(&host, &row, &old).unwrap().as_str(), "http://127.0.0.1:9388/notes/insulin%20study/zoom/?as=julian#c/123");
    let row = rename::Row { seat: None, ..row };
    assert_eq!(rename::renamed_url(&host, &row, &old).unwrap().query(), None);
}

#[test]
fn rename_receipt_includes_other_names_shortened_by_the_move() {
    let row = |path: &str, name: &str| rename::Row { path: path.into(), name: name.into(), seat: None, active: None };
    let before = vec![row("/held/insulin.zettel", "held/insulin"), row("/notes/insulin.zettel", "notes/insulin")];
    let after = vec![row("/held/new.zettel", "new"), row("/notes/insulin.zettel", "insulin")];
    assert_eq!(rename::name_changes(&before, &after, PathBuf::from("/held/insulin.zettel").as_path(), PathBuf::from("/held/new.zettel").as_path()), vec![("held/insulin".into(), "new".into()), ("notes/insulin".into(), "insulin".into())]);
}

#[tokio::test]
async fn trash_restart_keeps_the_same_origin() {
    let (_tmp, mut cfg) = cfg();
    let mut owned = launch(&client(), &cfg).await;
    let original = owned.host().unwrap().clone();
    let (_record_tmp, root, preview) = rename_fixture();
    let dest = rename::destination(&root, &preview, "renamed").unwrap();
    let stamp = rename::stamp(&preview.path).unwrap();
    owned.stop().await.unwrap();
    assert!(owned.host().is_none());
    rename::move_folder(&preview.path, &dest, stamp).unwrap();
    cfg.restart_port = original.origin.port_or_known_default();
    let mut next = launch(&client(), &cfg).await;
    assert_eq!(next.host().unwrap().origin, original.origin);
    assert_ne!(next.host().unwrap().identity.pid, original.identity.pid);
    let argv = fs::read_to_string(PathBuf::from(&cfg.baseline["HOME"]).join("argv")).unwrap();
    assert!(argv.ends_with(&format!("--port\n{}\n", cfg.restart_port.unwrap())));
    next.stop().await.unwrap();
}

#[test]
fn rename_updates_the_existing_sync_path_without_changing_identity_or_invites() {
    let (_tmp, cfg) = cfg();
    let held = rename::held_root(&cfg);
    let source = held.join("insulin.zettel");
    fs::create_dir_all(source.join("txns")).unwrap();
    fs::write(source.join("base.json"), b"base").unwrap();
    let source = source.canonicalize().unwrap();
    let preview = rename::Preview { name: "insulin".into(), path: source.clone(), record_id: REAL_RECORD_ID.into(), linking_records: 0 };
    let dest = rename::destination(&held, &preview, "new-name").unwrap();
    let sync = held.parent().unwrap().join("sync");
    fs::create_dir_all(&sync).unwrap();
    let binding = sync.join(format!("{}.json", preview.record_id));
    let original = serde_json::json!({ "recordId": preview.record_id, "dir": source, "relay": "https://example.test", "collisions": [], "pendingInvites": [{"seat":"nik", "secret":"test-only"}] });
    fs::write(&binding, original.to_string()).unwrap();
    rename::move_held(&cfg, &preview, &dest, rename::stamp(&source).unwrap()).unwrap();
    let mut expected = original;
    expected["dir"] = serde_json::json!(dest);
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&fs::read(&binding).unwrap()).unwrap(), expected);
    assert!(!source.exists());
    assert_eq!(fs::read(dest.join("base.json")).unwrap(), b"base");
}

#[test]
fn an_unreadable_sync_binding_refuses_before_moving_the_folder() {
    let (_tmp, cfg) = cfg();
    let (_record_tmp, root, preview) = rename_fixture();
    let sync = rename::held_root(&cfg).parent().unwrap().join("sync");
    fs::create_dir_all(&sync).unwrap();
    fs::write(sync.join(format!("{}.json", preview.record_id)), b"broken config").unwrap();
    let dest = rename::destination(&root, &preview, "new").unwrap();
    assert!(rename::move_held(&cfg, &preview, &dest, rename::stamp(&preview.path).unwrap()).is_err());
    assert!(preview.path.exists());
    assert!(!dest.exists());
}

/// THE MANAGED TYPE IS `Arc<State>`, AND NAMING IT WRONG ABORTS THE PROCESS.
///
/// `main` calls `.manage(state.clone())` where `state: Arc<State>`, so `app.state::<State>()`
/// resolves to nothing and Tauri panics — which, on the main thread inside a command, aborts.
/// It is NOT a compile error: `Manager::state::<T>()` is generic over any `T`, so the wrong
/// spelling type-checks perfectly and dies on the command's first line at runtime.
///
/// That shipped on 2026-09-14 in the Hire command (retired with the hiring door, board row 180)
/// and killed the app (SIGABRT) the first time the owner pressed Hire, with `cargo check` clean.
/// The repair was to name the managed type in ONE place, `app_state`; this gate is what stops the
/// raw spelling coming back beside it.
#[test]
fn state_is_never_looked_up_by_the_unmanaged_type() {
    // A GATE THAT GREPS SOURCE IS FOOLED BY ITS OWN SUBJECT — and this one was, immediately: the
    // doc comment on `app_state` explains the mistake by NAMING it, which tripped the check on its
    // first run. Comments are stripped before the check, so an explanation stays possible.
    let source: String = include_str!("main.rs")
        .lines()
        .map(|line| match line.find("//") {
            Some(at) => &line[..at],
            None => line,
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        !source.contains("state::<State>"),
        "main.rs looks up `state::<State>`, but `.manage()` stores an Arc<State> — that compiles \
         and aborts at runtime. Use `app_state(app)`."
    );
    assert!(
        source.contains("fn app_state(app: &tauri::AppHandle) -> Arc<State>"),
        "the one place that names the managed type is gone; every call site now names it itself"
    );
    // Every command reachable from the page must go through the helper, because a command is
    // exactly where a bad lookup becomes a crash the person sees rather than a log line.
    for command in ["fn request_rename", "fn request_trash"] {
        assert!(source.contains(command), "missing command: {command}");
    }
}

#[test]
fn trash_refuses_changed_paths_and_sync_bound_records() {
    let (_tmp, cfg) = cfg();
    let (_record, _root, preview) = rename_fixture();
    let stamp = rename::stamp(&preview.path).unwrap();
    trash::validate(&cfg, &preview, stamp).unwrap();
    assert!(trash::validate(&cfg, &preview, (stamp.0, stamp.1 + 1)).is_err());
    let mut invalid = preview.clone();
    invalid.path = preview.path.join("..");
    assert!(trash::validate(&cfg, &invalid, stamp).is_err());
    let sync = rename::held_root(&cfg).parent().unwrap().join("sync");
    fs::create_dir_all(&sync).unwrap();
    let binding = sync.join(format!("{}.json", preview.record_id));
    fs::write(&binding, serde_json::json!({"dir": preview.path}).to_string()).unwrap();
    assert!(trash::validate(&cfg, &preview, stamp).unwrap_err().contains("relay"));
    let mut damaged = preview.clone();
    damaged.record_id.clear();
    assert!(trash::validate(&cfg, &damaged, stamp).unwrap_err().contains("relay"));
    fs::write(&binding, "invalid").unwrap();
    assert!(trash::validate(&cfg, &preview, stamp).is_err());
    fs::write(&binding, serde_json::json!({"dir": "/another/copy.zettel"}).to_string()).unwrap();
    trash::validate(&cfg, &preview, stamp).unwrap();
    assert!(preview.path.exists());
}

#[test]
fn trash_moves_a_scratch_record_and_it_can_be_recovered_intact() {
    let (_tmp, cfg) = cfg();
    let (_record, _root, preview) = rename_fixture();
    let stamp = rename::stamp(&preview.path).unwrap();
    let trashed = trash::move_to_trash(&cfg, &preview, stamp).unwrap();
    // Restore our scratch directory immediately; this test leaves nothing in the user's Trash.
    fs::rename(&trashed, &preview.path).unwrap();
    assert_eq!(rename::stamp(&preview.path).unwrap(), stamp);
    assert_eq!(fs::read(preview.path.join("txns/julian/1.json")).unwrap(), b"immutable founding bytes\n");
    assert_eq!(fs::read(preview.path.join("base.json")).unwrap(), b"base bytes\n");
}

#[test]
fn after_trash_opens_the_recent_remaining_reading_page_without_the_index() {
    let host = Host { origin: "http://127.0.0.1:9388/".parse().unwrap(), identity: serde_json::from_value(facts(1)).unwrap() };
    let rows: Vec<rename::Row> = serde_json::from_value(serde_json::json!([
        {"name":"deleted","path":"/records/deleted.zettel","seat":"julian","active":"2026-09-19T00:00:00Z"},
        {"name":"older","path":"/records/older.zettel","seat":"julian","active":"2026-09-15T00:00:00Z"},
        {"name":"notes/recent work","path":"/records/recent work.zettel","seat":"julian","active":"2026-09-17T00:00:00Z"},
        {"name":"fixture","path":"/records/fixtures/test.zettel","seat":"julian","active":"2026-09-20T00:00:00Z"},
        {"name":"no seat","path":"/records/unseated.zettel","seat":null,"active":"2026-09-21T00:00:00Z"}
    ])).unwrap();
    let removed = std::path::Path::new("/records/deleted.zettel");
    let target = trash::next_url(&host, &rows, removed).unwrap();
    assert_eq!(target.as_str(), "http://127.0.0.1:9388/notes/recent%20work/zoom/?as=julian");
    assert_eq!(trash::next_url(&host, &rows[..1], removed).unwrap(), host.origin);
}

#[tokio::test]
async fn native_rename_brackets_the_move_and_releases_even_on_a_collision() {
    for collision in [false, true] {
        let (_tmp, cfg) = cfg();
        let (_record, root, preview) = rename_fixture();
        let dest = rename::destination(&root, &preview, "new").unwrap();
        let stamp = rename::stamp(&preview.path).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = Host { origin: format!("http://{}/", listener.local_addr().unwrap()).parse().unwrap(), identity: serde_json::from_value(facts(1)).unwrap() };
        let source = preview.path.clone(); let target = dest.clone();
        let responder = std::thread::spawn(move || {
            for action in ["prepare", "finish"] {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut bytes = Vec::new();
                let body = loop {
                    let mut chunk = [0; 4096]; let n = stream.read(&mut chunk).unwrap(); assert!(n > 0);
                    bytes.extend_from_slice(&chunk[..n]);
                    let request = String::from_utf8_lossy(&bytes);
                    if let Some((head, body)) = request.split_once("\r\n\r\n") {
                        let length: usize = head.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length: ").map(str::to_owned)).unwrap().parse().unwrap();
                        if body.len() >= length { break serde_json::from_str::<serde_json::Value>(&body[..length]).unwrap(); }
                    }
                };
                assert_eq!(body["action"], action);
                if action == "prepare" {
                    assert_eq!(body["source"], source.to_str().unwrap());
                    if collision { fs::create_dir(&target).unwrap(); }
                } else {
                    assert_eq!(body["token"], "move-receipt");
                    assert_eq!(source.exists(), collision);
                    assert_eq!(rename::stamp(if collision { &source } else { &target }).unwrap(), stamp);
                }
                let response = "{\"token\":\"move-receipt\"}";
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response.len(), response).unwrap();
            }
        });
        assert_eq!(rename::move_live(&cfg, &host, &preview, &dest, stamp).await.is_err(), collision);
        responder.join().unwrap();
    }
}
