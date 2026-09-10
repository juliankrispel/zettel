use super::*;
use crate::butler::*;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    time::Instant,
};
use tempfile::TempDir;

fn cfg() -> (TempDir, Config) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let baseline = BTreeMap::from([
        ("PATH".into(), "/usr/bin:/bin:/usr/sbin:/sbin".into()),
        ("HOME".into(), root.display().to_string()),
        ("USER".into(), "fixture".into()),
        ("TMPDIR".into(), root.display().to_string()),
    ]);
    let recipe = Recipe {
        program_arguments: vec![
            std::env::current_exe().unwrap().display().to_string(),
            "--exact".into(),
            "tests::fake_process".into(),
            "--nocapture".into(),
        ],
        working_directory: Some(root.into()),
        environment_variables: BTreeMap::from([
            ("COLOPHON_TEST_ROOT".into(), root.display().to_string()),
            ("COLOPHON_TEST_PORT".into(), port.to_string()),
        ]),
        standard_out_path: root.join("fake.log"),
        standard_error_path: root.join("fake.log"),
    };
    let cfg = Config {
        recipe,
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
    let receipt = serde_json::json!({"argv":std::env::args().collect::<Vec<_>>(),"cwd":std::env::current_dir().unwrap(),"env":std::env::vars().collect::<BTreeMap<_,_>>()});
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
    let (tmp, cfg) = cfg();
    let http = client();
    let mut fake = cfg.recipe.spawn(&cfg.baseline).unwrap();
    ready(&http, &cfg).await;
    let mut attached = launch(&http, &cfg).await;
    assert_eq!(attached.label(), "attached");
    attached.stop().await.unwrap();
    assert!(alive(fake.id()));
    assert_eq!(spawn_count(&tmp), 1);
    fake.kill().unwrap();
    fake.wait().unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn owner_uses_exact_recipe_and_stops_only_its_child() {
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
    assert_eq!(raw["argv"], serde_json::json!(cfg.recipe.program_arguments));
    assert_eq!(
        PathBuf::from(raw["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        tmp.path().canonicalize().unwrap()
    );
    assert_eq!(
        raw["env"],
        serde_json::json!(cfg.recipe.environment(&cfg.baseline))
    );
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
    let mut successor = cfg.recipe.spawn(&cfg.baseline).unwrap();
    let fresh = ready(&http, &cfg).await;
    a.update(fresh).unwrap();
    assert_eq!(a.label(), "attached");
    a.stop().await.unwrap();
    assert!(alive(successor.id()));
    successor.kill().unwrap();
    successor.wait().unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn none_refuses_foreign_live_pid_bad_recipe_and_startup_exit() {
    let (tmp, mut cfg) = cfg();
    let http = client();
    cfg.recipe
        .environment_variables
        .insert("COLOPHON_TEST_FOREIGN".into(), "1".into());
    let mut fake = cfg.recipe.spawn(&cfg.baseline).unwrap();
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
    cfg.recipe
        .environment_variables
        .remove("COLOPHON_TEST_FOREIGN");
    cfg.recipe
        .environment_variables
        .insert("COLOPHON_TEST_EXIT".into(), "1".into());
    assert_eq!(launch(&http, &cfg).await.label(), "none");
    assert!(Recipe::read(&tmp.path().join("missing.plist")).is_err());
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
    cfg.recipe
        .environment_variables
        .insert("COLOPHON_TEST_HANG".into(), "1".into());
    let mut fake = cfg.recipe.spawn(&cfg.baseline).unwrap();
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
        "http://127.0.0.1:9388/a/b%20%3F/?as=julian"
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
    cfg.recipe
        .environment_variables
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
    cfg.recipe
        .environment_variables
        .insert("COLOPHON_TEST_PROTOCOL".into(), "1".into());
    let mut fake = cfg.recipe.spawn(&cfg.baseline).unwrap();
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
