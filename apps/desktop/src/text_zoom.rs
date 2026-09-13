//! Page size belongs to this device, beside its identity, never to a record or shelf.
use crate::{
    butler::{Config, Result},
    first_run,
};
use std::{fs, io::Write, os::unix::fs::OpenOptionsExt};

const LADDER: [f64; 8] = [0.75, 0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextZoom(usize);

impl Default for TextZoom {
    fn default() -> Self {
        Self(2)
    }
}

impl TextZoom {
    pub fn factor(self) -> f64 {
        LADDER[self.0]
    }

    pub fn changed(self, menu_id: &str) -> Option<Self> {
        Some(match menu_id {
            "text-larger" | "text-larger-equal" => Self((self.0 + 1).min(LADDER.len() - 1)),
            "text-smaller" => Self(self.0.saturating_sub(1)),
            "text-actual" => Self::default(),
            _ => return None,
        })
    }

    pub fn read(cfg: &Config) -> Result<Self> {
        let path = first_run::config_dir(cfg).join("text-zoom.json");
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(format!("Cannot read {}: {e}", path.display())),
        };
        if let Ok(factor) = serde_json::from_slice::<f64>(&bytes) {
            if let Some(index) = LADDER.iter().position(|&step| step == factor) {
                return Ok(Self(index));
            }
        }
        // A damaged preference must not make the reading page unusable. The next explicit
        // choice replaces it; merely opening a window leaves the original bytes alone.
        eprintln!("{}: invalid text size; using Actual Size", path.display());
        Ok(Self::default())
    }

    pub fn save(self, cfg: &Config) -> Result<()> {
        let dir = first_run::config_dir(cfg);
        fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
        let path = dir.join("text-zoom.json");
        let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
        // Publish complete bytes before changing any window. A refused write keeps the old
        // preference intact, and an interrupted write cannot leave a half-written JSON number.
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)
            .map_err(|e| format!("Cannot prepare text size: {e}"))?;
        let result = file
            .write_all(serde_json::to_string(&self.factor()).unwrap().as_bytes())
            .and_then(|_| file.sync_all())
            .and_then(|_| fs::rename(&temporary, &path));
        drop(file);
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result.map_err(|e| format!("Cannot save text size: {e}"))
    }
}
