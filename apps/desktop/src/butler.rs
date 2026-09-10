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

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct Recipe {
    pub program_arguments: Vec<String>,
    pub working_directory: Option<PathBuf>,
    #[serde(default)]
    pub environment_variables: BTreeMap<String, String>,
    pub standard_out_path: PathBuf,
    pub standard_error_path: PathBuf,
}
impl Recipe {
    pub fn read(path: &Path) -> Result<Self> {
        let recipe: Self =
            plist::from_file(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if recipe
            .program_arguments
            .first()
            .is_none_or(|s| !Path::new(s).is_absolute())
            || !recipe.program_arguments.iter().any(|s| s == "serve")
            || recipe
                .working_directory
                .as_ref()
                .is_some_and(|p| !p.is_absolute())
        {
            return Err("launch agent needs absolute executable/cwd and serve argv".into());
        }
        Ok(recipe)
    }
    pub fn environment(&self, baseline: &BTreeMap<String, String>) -> BTreeMap<String, String> {
        let mut env = baseline.clone();
        env.extend(self.environment_variables.clone());
        env
    }
    pub fn spawn(&self, baseline: &BTreeMap<String, String>) -> Result<Child> {
        let env = self.environment(baseline);
        let log = |path: &Path| -> Result<File> {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .map_err(|e| e.to_string())
        };
        let cwd = self.working_directory.as_deref().unwrap_or(Path::new("/"));
        eprintln!(
            "spawn argv={:?} cwd={} env_keys={:?}",
            self.program_arguments,
            cwd.display(),
            env.keys().collect::<Vec<_>>()
        );
        Command::new(&self.program_arguments[0])
            .args(&self.program_arguments[1..])
            .current_dir(cwd)
            .env_clear()
            .envs(env)
            .stdin(Stdio::null())
            .stdout(log(&self.standard_out_path)?)
            .stderr(log(&self.standard_error_path)?)
            .spawn()
            .map_err(|e| e.to_string())
    }
}

pub struct Config {
    pub recipe: Recipe,
    pub baseline: BTreeMap<String, String>,
    pub note: PathBuf,
    pub lock: PathBuf,
    pub port: u16,
}
impl Config {
    pub fn load(home: &Path, baseline: BTreeMap<String, String>) -> Result<Self> {
        let recipe = Recipe::read(&home.join("Library/LaunchAgents/com.zettel.serve.plist"))?;
        let env = recipe.environment(&baseline);
        let xdg = |key: &str, fallback: PathBuf| {
            env.get(key)
                .filter(|s| !s.trim().is_empty())
                .map(|s| PathBuf::from(s.trim()))
                .unwrap_or(fallback)
        };
        let state = xdg("XDG_STATE_HOME", home.join(".local/state")).join("zettel");
        let config = xdg("XDG_CONFIG_HOME", home.join(".config")).join("zettel/serve.json");
        let port = match fs::read(&config) {
            Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
                .map_err(|e| e.to_string())?
                .get("port")
                .and_then(|v| v.as_u64())
                .filter(|n| *n <= 65535)
                .ok_or("invalid serve.json port")? as u16,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 9388,
            Err(e) => return Err(e.to_string()),
        };
        let port = if let Some(at) = recipe
            .program_arguments
            .iter()
            .rposition(|arg| arg == "--port")
        {
            recipe
                .program_arguments
                .get(at + 1)
                .ok_or("--port has no value")?
                .parse::<u16>()
                .map_err(|_| "invalid launch-agent --port")?
        } else {
            port
        };
        Ok(Self {
            recipe,
            baseline,
            note: state.join("server.json"),
            lock: home.join("Library/Application Support/app.colophon.desktop/startup.lock"),
            port,
        })
    }
}

pub enum Ownership {
    Attached(Host),
    Owner { child: Child, host: Host },
    None(String),
}
impl Ownership {
    pub fn host(&self) -> Option<&Host> {
        match self {
            Self::Attached(h) | Self::Owner { host: h, .. } => Some(h),
            Self::None(_) => None,
        }
    }
    pub fn label(&self) -> &'static str {
        match self {
            Self::Attached(_) => "attached",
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
        *self = Self::Attached(fresh);
        Ok(())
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
            ports.insert(0, n.port);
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
pub async fn launch(http: &Client, cfg: &Config) -> Ownership {
    match launch_checked(http, cfg).await {
        Ok(s) => {
            eprintln!("ownership={}", s.label());
            s
        }
        Err(e) => {
            eprintln!("ownership=none reason={e}");
            Ownership::None(e)
        }
    }
}
async fn launch_checked(http: &Client, cfg: &Config) -> Result<Ownership> {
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
    if let Some(host) = discover(http, cfg).await? {
        return Ok(Ownership::Attached(host));
    }
    let mut child = cfg.recipe.spawn(&cfg.baseline)?;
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
                    return Ok(Ownership::Owner { child, host });
                }
                if exited.is_some() {
                    return Ok(Ownership::Attached(host));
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

pub fn job_loaded() -> Result<bool> {
    let output = Command::new("/bin/launchctl")
        .args([
            "print",
            &format!("gui/{}/com.zettel.serve", unsafe { libc::getuid() }),
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        return Ok(true);
    }
    let message = String::from_utf8_lossy(&output.stderr);
    if message.contains("Could not find service")
        || message.contains("Could not find specified service")
    {
        Ok(false)
    } else {
        Err(format!("cannot determine launchd job state: {message}"))
    }
}
