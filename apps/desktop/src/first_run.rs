use crate::butler::{Config, Result};
use std::{fs, path::PathBuf};

pub fn home(real: PathBuf) -> Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(value) = std::env::var_os("COLOPHON_HOME") {
        let path = PathBuf::from(value);
        if !path.is_absolute() {
            return Err("COLOPHON_HOME must be an absolute path".into());
        }
        return Ok(path);
    }
    Ok(real)
}

pub fn config_dir(cfg: &Config) -> PathBuf {
    PathBuf::from(&cfg.baseline["HOME"]).join(".config/zettel")
}

pub struct Settings {
    pub seat: Option<String>,
    pub roots: Vec<String>,
    pub folder: PathBuf,
}
impl Settings {
    pub fn read(cfg: &Config) -> Result<Self> {
        let dir = config_dir(cfg);
        // No machine-readable CLI status exists. Mirror readGlobalSeat (seat.ts), not
        // readStoredSeat: identity.json is global; seats.json contains record overrides.
        let seat = fs::read(dir.join("identity.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .and_then(|v| v.get("seat")?.as_str().map(str::trim).map(str::to_owned))
            .filter(|s| !s.is_empty() && !s.contains('/'));
        // Like readRootsChecked (roots.ts), missing is empty; corrupt/unreadable refuses.
        let path = dir.join("roots.json");
        let roots = match fs::read(&path) {
            Ok(bytes) => {
                let value: serde_json::Value = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("{}: {e}", path.display()))?;
                value
                    .as_array()
                    .ok_or_else(|| {
                        format!("{} must hold a JSON array of folder paths.", path.display())
                    })?
                    .iter()
                    .filter_map(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        let folder = roots.first().map(PathBuf::from).unwrap_or_else(|| {
            // custody.ts defaultHeldRoot; the cleared child environment has no XDG override.
            PathBuf::from(&cfg.baseline["HOME"]).join(".local/share/zettel/held")
        });
        Ok(Self {
            seat,
            roots,
            folder,
        })
    }
    pub fn needed(&self) -> bool {
        self.seat.is_none() || self.roots.is_empty()
    }
}

/// None is Cancel: no CLI calls, folder creation, or settings writes.
pub fn save(cfg: &Config, answers: Option<(&str, &std::path::Path)>) -> Result<bool> {
    let Some((seat, folder)) = answers else {
        return Ok(false);
    };
    if !folder.is_absolute() {
        return Err("Choose an absolute folder path.".into());
    }
    let folder_text = folder.to_str().ok_or("folder is not UTF-8")?;
    let paths = [
        config_dir(cfg).join("identity.json"),
        config_dir(cfg).join("roots.json"),
    ];
    let before = paths
        .iter()
        .map(|p| match fs::read(p) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        })
        .collect::<Result<Vec<_>>>()?;
    let result = (|| {
        // Name validation belongs to the CLI. A refused name creates no folder or root.
        cfg.sidecar
            .run(&cfg.baseline, &["seat", "--global", "--", seat])?;
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        cfg.sidecar
            .run(&cfg.baseline, &["roots", "add", "--", folder_text])
    })();
    if let Err(error) = result {
        // Two CLI verbs aren't a transaction. Restore pre-existing bytes on failure so
        // cancelling after a refused folder cannot leave a newly selected identity behind.
        for (path, original) in paths.iter().zip(before) {
            let restored = match original {
                Some(bytes) => fs::write(path, bytes),
                None => match fs::remove_file(path) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    result => result,
                },
            };
            restored.map_err(|e| format!("{error}\nCould not restore {}: {e}", path.display()))?;
        }
        return Err(error);
    }
    Ok(true)
}

/// One AppKit form, with an AppKit folder picker. No webview or remote IPC grants.
pub fn sheet(
    cfg: &Config,
    settings: Settings,
    cancelled: &std::sync::atomic::AtomicBool,
) -> Result<bool> {
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSAlert, NSOpenPanel, NSTextField, NSView};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSURL};
    let mtm = MainThreadMarker::new().ok_or("first-run sheet requires main thread")?;
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("Welcome to Colophon"));
    let introduction = "Choose your name and the folder Colophon will include in your library. New records live in Colophon's app-held folder.";
    alert.setInformativeText(&NSString::from_str(introduction));
    alert.addButtonWithTitle(&NSString::from_str("Continue"));
    alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    alert.addButtonWithTitle(&NSString::from_str("Choose Folder…"));
    let frame = |y, height| NSRect::new(NSPoint::new(0.0, y), NSSize::new(380.0, height));
    let view = NSView::initWithFrame(NSView::alloc(mtm), frame(0.0, 125.0));
    let label = |text: &str, y| {
        let field = NSTextField::initWithFrame(NSTextField::alloc(mtm), frame(y, 22.0));
        field.setStringValue(&NSString::from_str(text));
        field.setEditable(false);
        field.setBezeled(false);
        field.setDrawsBackground(false);
        view.addSubview(&field);
        field
    };
    label("Your name (seat)", 100.0);
    let name = NSTextField::initWithFrame(NSTextField::alloc(mtm), frame(72.0, 26.0));
    name.setStringValue(&NSString::from_str(settings.seat.as_deref().unwrap_or("")));
    view.addSubview(&name);
    label("Folder for records", 40.0);
    let mut folder = settings.folder;
    let folder_label = label(&folder.display().to_string(), 12.0);
    folder_label.setSelectable(true);
    alert.setAccessoryView(Some(&view));
    alert.window().setInitialFirstResponder(Some(&name));
    loop {
        if cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            return save(cfg, None);
        }
        match alert.runModal() {
            1000 => match save(cfg, Some((&name.stringValue().to_string(), &folder))) {
                Ok(done) => return Ok(done),
                Err(error) => alert.setInformativeText(&NSString::from_str(&error)),
            },
            1002 => {
                let picker = NSOpenPanel::openPanel(mtm);
                picker.setCanChooseDirectories(true);
                picker.setCanChooseFiles(false);
                picker.setAllowsMultipleSelection(false);
                picker.setCanCreateDirectories(true);
                picker.setPrompt(Some(&NSString::from_str("Choose Folder")));
                // An absent default must not be created just by opening/cancelling the form.
                let existing = folder.ancestors().find(|p| p.is_dir()).unwrap();
                picker.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(
                    &existing.display().to_string(),
                ))));
                if picker.runModal() == 1 {
                    if let Some(path) = picker.URL().and_then(|url| url.path()) {
                        folder = PathBuf::from(path.to_string());
                        folder_label.setStringValue(&path);
                    }
                }
            }
            _ => return save(cfg, None),
        }
    }
}
