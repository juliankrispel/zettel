use super::*;
use crate::butler::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    time::Instant,
};
use tempfile::TempDir;

#[test]
fn desktop_titlebar_is_attached_and_grants_only_loopback_window_controls() {
    let source = include_str!("main.rs");
    for call in [
        ".title(\"Colophon\")",
        ".title_bar_style(TitleBarStyle::Overlay)",
        ".hidden_title(true)",
        ".traffic_light_position(LogicalPosition::new(14.0, 22.0))",
        ".initialization_script(include_str!(\"desktop-init.js\"))",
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
    assert_eq!(
        capability["permissions"],
        serde_json::json!([
            "core:window:allow-start-dragging",
            "core:window:allow-internal-toggle-maximize"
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
        let _ = stream.read(&mut request);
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
async fn attached_quit_never_stops_preexisting_child() {
    let (tmp, mut cfg) = cfg();
    let http = client();
    let mut fake = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    ready(&http, &cfg).await;
    cfg.sidecar.node = tmp.path().join("absent-node");
    let mut attached = launch(&http, &cfg).await;
    assert_eq!(attached.label(), "attached");
    attached.stop().await.unwrap();
    assert!(alive(fake.id()));
    assert_eq!(spawn_count(&tmp), 1);
    fake.kill().unwrap();
    fake.wait().unwrap();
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
async fn simultaneous_instances_share_one_spawn_and_replacement_is_never_owned() {
    let (tmp, cfg) = cfg();
    let http = client();
    let (mut a, mut b) = tokio::join!(launch(&http, &cfg), launch(&http, &cfg));
    assert_eq!(spawn_count(&tmp), 1);
    assert_ne!(a.label(), b.label());
    if a.label() != "owner" {
        std::mem::swap(&mut a, &mut b);
    }
    let pid = a.host().unwrap().identity.pid;
    b.stop().await.unwrap();
    assert!(alive(pid));
    a.stop().await.unwrap();
    let mut successor = cfg.sidecar.spawn(&cfg.baseline, &cfg.log).unwrap();
    let fresh = ready(&http, &cfg).await;
    a.update(fresh).unwrap();
    assert_eq!(a.label(), "attached");
    a.stop().await.unwrap();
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
    let mut attached = launch(&client(), &cfg).await;
    assert_eq!(attached.label(), "attached");
    let pid = attached.host().unwrap().identity.pid;
    attached.stop().await.unwrap();
    assert!(alive(pid));
    // This fake was spawned transitively by our test launcher, never discovered on the real host.
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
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

// Optional real-runtime receipt: isolated HOME/port, no records, no access to the live host.
//
// THE LIBRARY IS PRECONFIGURED, ON PURPOSE. `zettel serve` refuses with zero roots ("no folders
// are configured, so there is nothing to serve"), and the app must never grant a folder on its
// own -- naming the seat and the folder is row 96's native sheet, which runs BEFORE the spawn.
// So this gate proves what row 95 owns: the bundled Node and the bundled CLI reach the front
// door with no Node and no zettel on PATH. The fixture writes an empty library into the isolated
// home's roots.json the way that sheet will; a truly fresh profile is row 96's receipt.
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
    fs::write(
        tmp.path().join(".config/zettel/roots.json"),
        serde_json::json!([library]).to_string(),
    )
    .unwrap();
    let cfg = Config::load(tmp.path(), env, sidecar).unwrap();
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
        .output()
        .unwrap();
    let command = String::from_utf8(ps.stdout).unwrap();
    eprintln!("bundled child: {command}");
    // Keep all assertions after stop, so a failed HTTP receipt still cleans up the child.
    let front = http.get(host.origin.clone()).send().await;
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
        .output()
        .unwrap();
    eprintln!("bundled cwd: {}", String::from_utf8_lossy(&cwd.stdout));
    owner.stop().await.unwrap();
    assert!(command.contains(&format!(
        "{} {} serve --no-browser",
        cfg.sidecar.node.display(),
        cfg.sidecar.entry.display()
    )));
    let front = front.unwrap();
    eprintln!("front door HTTP {}", front.status());
    assert!(front.status().is_success() || front.status().is_redirection());
    let shell = shell.unwrap();
    eprintln!("shell bundle HTTP {}", shell.status());
    assert!(shell.status().is_success());
    assert!(!alive(host.identity.pid));
}
