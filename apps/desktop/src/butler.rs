use reqwest::{Client, Url};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

pub const IDENTITY: &str = "/.well-known/zettel";
pub const ATTACH_TIMEOUT: Duration = Duration::from_secs(10);
pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Deserialize)]
pub struct Identity {
    pub protocol: u32,
    pub pid: u32,
    pub epoch: String,
    pub roots: Vec<String>,
    pub documents: Vec<String>,
    #[serde(rename = "unreachableRoots")]
    pub unreachable_roots: Vec<RootFailure>,
    #[serde(rename = "rootsProblem")]
    pub roots_problem: Option<String>,
    pub version: Option<String>,
    pub seat: Option<String>,
}
#[derive(Clone, Debug, Deserialize)]
pub struct RootFailure {
    #[serde(rename = "root")]
    pub _root: String,
    #[serde(rename = "reason")]
    pub _reason: String,
}
#[derive(Clone, Debug)]
pub struct Host {
    pub origin: Url,
    pub identity: Identity,
}
#[derive(Deserialize)]
struct Note {
    port: u16,
    pid: u32,
    epoch: Option<String>,
}

pub fn client() -> Client {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(ATTACH_TIMEOUT)
        .build()
        .expect("HTTP client")
}
pub async fn identity(http: &Client, origin: Url) -> Result<Host> {
    let start = Instant::now();
    let result = async {
        let response = http
            .get(origin.join(IDENTITY).map_err(|e| e.to_string())?)
            .timeout(ATTACH_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if response.status() != 200 {
            return Err(format!("identity HTTP {}", response.status()));
        }
        let raw: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
        // Missing seat differs from explicit null: an old host must not masquerade as unseated.
        if !raw
            .get("seat")
            .is_some_and(|s| s.is_null() || s.as_str().is_some_and(|s| !s.trim().is_empty()))
        {
            return Err(
                "host has no valid seat field; restart with the desktop fence grants".into(),
            );
        }
        if !raw
            .get("rootsProblem")
            .is_some_and(|s| s.is_null() || s.is_string())
        {
            return Err("host has no rootsProblem field".into());
        }
        let facts: Identity = serde_json::from_value(raw).map_err(|e| e.to_string())?;
        if !matches!(facts.protocol, 5 | 6) || facts.pid == 0 || facts.epoch.is_empty() {
            return Err("invalid host identity or unsupported protocol".into());
        }
        if facts.version.as_ref().is_some_and(|s| s.is_empty()) {
            return Err("empty host version".into());
        }
        eprintln!(
            "identity pid={} roots={} records={} partial_roots={} roots_problem={}",
            facts.pid,
            facts.roots.len(),
            facts.documents.len(),
            facts.unreachable_roots.len(),
            facts.roots_problem.is_some()
        );
        Ok(Host {
            origin,
            identity: facts,
        })
    }
    .await;
    eprintln!(
        "identity latency_ms={} result={}{}",
        start.elapsed().as_millis(),
        if result.is_ok() { "ok" } else { "failed" },
        if start.elapsed() > Duration::from_secs(2) {
            " follow-up=serve-latency"
        } else {
            ""
        }
    );
    result
}

#[derive(Clone, Debug)]
pub struct Sidecar {
    pub node: PathBuf,
    pub entry: PathBuf,
}
impl Sidecar {
    pub fn resolve(executable: &Path, resources: &Path, dev: Option<&Path>) -> Result<Self> {
        if let Some(root) = dev {
            if !root.is_absolute() {
                return Err(format!(
                    "sidecar override must be absolute: {}",
                    root.display()
                ));
            }
            return Ok(Self {
                node: root.join(concat!("node-", env!("TAURI_ENV_TARGET_TRIPLE"))),
                entry: root.join("dist/zettel.js"),
            });
        }
        // Tauri externalBin places the unsuffixed binary beside the app executable.
        Ok(Self {
            node: executable.with_file_name("node"),
            entry: resources.join("zettel-dist/zettel.js"),
        })
    }
    pub fn command(&self, env: &BTreeMap<String, String>, args: &[&str]) -> Result<Command> {
        for path in [&self.node, &self.entry] {
            if !path.is_absolute() || !path.is_file() {
                return Err(format!(
                    "missing bundled sidecar file (absolute path required): {}",
                    path.display()
                ));
            }
        }
        let mut command = Command::new(&self.node);
        command
            .arg(&self.entry)
            .args(args)
            .current_dir("/")
            .env_clear()
            .envs(env)
            .stdin(Stdio::null());
        Ok(command)
    }
    pub fn run(&self, env: &BTreeMap<String, String>, args: &[&str]) -> Result<()> {
        let output = self
            .command(env, args)?
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            // Keep the CLI's refusal intact, including its punctuation and newline.
            Err(String::from_utf8_lossy(&output.stderr).into_owned())
        }
    }
    pub fn spawn(&self, env: &BTreeMap<String, String>, log: &Path) -> Result<Child> {
        self.spawn_on(env, log, None)
    }
    fn spawn_on(&self, env: &BTreeMap<String, String>, log: &Path, port: Option<u16>) -> Result<Child> {
        let mut command = self.command(env, &["serve", "--no-browser"])?;
        if let Some(port) = port { command.args(["--port", &port.to_string()]); }
        if let Some(parent) = log.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        let output = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log)
            .map_err(|e| format!("{}: {e}", log.display()))?;
        eprintln!(
            "spawn argv={:?} cwd=/ env_keys={:?}",
            [
                &self.node.to_string_lossy(),
                &self.entry.to_string_lossy(),
                &"serve".into(),
                &"--no-browser".into()
            ],
            env.keys().collect::<Vec<_>>()
        );
        if let Some(port) = port { eprintln!("restart keeps origin with --port {port}"); }
        command
            .stderr(output.try_clone().map_err(|e| e.to_string())?)
            .stdout(output)
            .spawn()
            .map_err(|e| format!("{}: {e}", self.node.display()))
    }
}

#[derive(Clone)]
pub struct Config {
    pub sidecar: Sidecar,
    pub baseline: BTreeMap<String, String>,
    pub log: PathBuf,
    pub note: PathBuf,
    pub lock: PathBuf,
    pub port: u16,
    // A rename restarts at the existing origin, even if serve.json originally asked for port 0.
    // Browser storage belongs to that origin; changing it would strand the reader's offsets.
    pub restart_port: Option<u16>,
}
impl Config {
    pub fn load(home: &Path, baseline: BTreeMap<String, String>, sidecar: Sidecar) -> Result<Self> {
        let state = home.join(".local/state/zettel");
        let config = home.join(".config/zettel/serve.json");
        let port = match fs::read(&config) {
            Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
                .map_err(|e| format!("{}: {e}", config.display()))?
                .get("port")
                .and_then(|v| v.as_u64())
                .filter(|n| *n <= 65535)
                .ok_or("invalid serve.json port")? as u16,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 9388,
            Err(e) => return Err(format!("{}: {e}", config.display())),
        };
        Ok(Self {
            sidecar,
            baseline,
            log: home.join("Library/Logs/Colophon/butler.log"),
            note: state.join("server.json"),
            lock: home.join("Library/Application Support/app.colophon.desktop/startup.lock"),
            port,
            restart_port: None,
        })
    }
}

pub enum Ownership {
    Owner { child: Child, host: Host },
    None(String),
}
impl Ownership {
    pub fn host(&self) -> Option<&Host> {
        match self {
            Self::Owner { host: h, .. } => Some(h),
            Self::None(_) => None,
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            Self::Owner { .. } => "owner",
            Self::None(_) => "none",
        }
    }
    pub fn owns_running_child(&mut self) -> Result<bool> {
        if let Self::Owner { child, .. } = self {
            if child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Ok(true);
            }
            *self = Self::None("owned butler exited".into());
        }
        Ok(false)
    }
    pub fn update(&mut self, fresh: Host) -> Result<()> {
        if let Self::Owner { child, host } = self {
            let exited = child.try_wait().map_err(|e| e.to_string())?.is_some();
            if !exited
                && fresh.identity.pid == child.id()
                && fresh.identity.epoch == host.identity.epoch
            {
                *host = fresh;
                return Ok(());
            }
            // A live retained child is not silently orphaned when somebody else takes the origin.
            if !exited {
                return Err("host identity changed while owned child remains alive".into());
            }
        }
        *self =
            Self::None("owned butler exited; relaunch Colophon to start its bundled host".into());
        Err("the responding host is not Colophon’s running child".into())
    }
    pub async fn stop(&mut self) -> Result<()> {
        if let Self::Owner { child, .. } = self {
            stop_child(child).await?;
        }
        *self = Self::None("closed".into());
        Ok(())
    }
}
pub fn alive(pid: u32) -> bool {
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    // EPERM still means a process exists. Never signal a PID read from discovery.
    unsafe {
        libc::kill(pid as i32, 0) == 0
            || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
}
async fn stop_child(child: &mut Child) -> Result<()> {
    if child.try_wait().map_err(|e| e.to_string())?.is_some() {
        return Ok(());
    }
    if unsafe { libc::kill(child.id() as i32, libc::SIGTERM) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("owned butler did not stop after SIGTERM".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
fn origin(port: u16) -> Url {
    Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap()
}
fn note(path: &Path) -> Option<Note> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub async fn discover(http: &Client, cfg: &Config) -> Result<Option<Host>> {
    let note = note(&cfg.note);
    let mut ports = vec![cfg.port];
    if let Some(n) = &note {
        if n.port != cfg.port {
            ports.push(n.port);
        }
    }
    for port in ports.into_iter().filter(|p| *p != 0) {
        match identity(http, origin(port)).await {
            Ok(host) => return Ok(Some(host)),
            Err(error) => {
                // Only a refused TCP connection establishes absence. Timeouts and foreign HTTP do not.
                let addr = ([127, 0, 0, 1], port).into();
                match std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(1)) {
                    Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {}
                    _ => return Err(error),
                }
            }
        }
    }
    if note.as_ref().is_some_and(|n| alive(n.pid)) {
        return Err("recorded PID remains alive but identity is unreachable".into());
    }
    Ok(None)
}
// The stop door asks the verified host to stop itself. Its PID is never a signal target.
async fn take_over(http: &Client, host: &Host) -> Result<()> {
    let result = async {
        #[derive(Deserialize)]
        struct Stopped {
            stopping: bool,
            pid: u32,
            epoch: String,
        }
        let response = http
            .post(host.origin.join("/.well-known/zettel/stop").map_err(|e| e.to_string())?)
            .timeout(ATTACH_TIMEOUT)
            .send()
            .await
            .map_err(|e| format!("the stop request failed: {e}"))?;
        if response.status() != 200 {
            return Err(format!("the stop request returned HTTP {}", response.status()));
        }
        let stopped: Stopped = response.json().await.map_err(|e| format!("invalid stop reply: {e}"))?;
        if !stopped.stopping || stopped.pid != host.identity.pid || stopped.epoch != host.identity.epoch {
            return Err("the stop reply did not confirm the identified host".into());
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        let addr = ([127, 0, 0, 1], host.origin.port_or_known_default().ok_or("host has no port")?).into();
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("the port is still held after waiting 10 seconds".into());
            }
            // As in discover, only ConnectionRefused proves absence, not an HTTP failure.
            if matches!(std::net::TcpStream::connect_timeout(&addr, remaining.min(Duration::from_secs(1))),
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused)
            {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }.await;
    result.map_err(|reason: String| format!(
        "Colophon could not take over the zettel host at {} (pid {}, version {}): {reason}. \
         Its bundled host was not started. Colophon will stay in the menu bar; stop the holder and relaunch Colophon.",
        host.origin, host.identity.pid, host.identity.version.as_deref().unwrap_or("unknown")
    ))
}

pub async fn launch(
    http: &Client,
    cfg: &Config,
    prepare: impl AsyncFnOnce() -> Result<bool>,
) -> Result<Option<Ownership>> {
    let path = cfg.lock.clone();
    let _lock = tokio::task::spawn_blocking(move || -> Result<File> {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let f = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        f.lock().map_err(|e| e.to_string())?;
        Ok(f)
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut existing = discover(http, cfg).await?;
    // First-run setup comes before any takeover/spawn. A live host already has its profile;
    // only confirmed absence needs the settings decision and possibly the native sheet.
    if existing.is_none() {
        if !prepare().await? {
            return Ok(None);
        }
        // A CLI host may have appeared while the person filled out the sheet.
        existing = discover(http, cfg).await?;
    }
    if let Some(host) = existing {
        // Refuse missing bundle files before disrupting a working host.
        cfg.sidecar
            .command(&cfg.baseline, &["serve", "--no-browser"])?;
        take_over(http, &host).await?;
    }
    let mut child = cfg.sidecar.spawn_on(&cfg.baseline, &cfg.log, cfg.restart_port)?;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let exited = child.try_wait().map_err(|e| e.to_string())?;
        if let Some(n) = note(&cfg.note) {
            if let Ok(host) = identity(http, origin(n.port)).await {
                if exited.is_none()
                    && host.identity.pid == child.id()
                    && n.pid == child.id()
                    && n.epoch.as_deref() == Some(host.identity.epoch.as_str())
                {
                    return Ok(Some(Ownership::Owner { child, host }));
                }
                if exited.is_some() {
                    return Err(format!(
                        "The bundled host exited and another zettel host holds {} (pid {}, version {}). \
                         Colophon will stay in the menu bar; relaunch to take over.",
                        host.origin, host.identity.pid, host.identity.version.as_deref().unwrap_or("unknown")
                    ));
                }
            }
        }
        if let Some(exit) = exited {
            return Err(format!(
                "serve exited before readiness: {exit}; inspect its log"
            ));
        }
        if Instant::now() >= deadline {
            stop_child(&mut child).await?;
            return Err("serve did not become ready within 30 seconds; inspect its log".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
