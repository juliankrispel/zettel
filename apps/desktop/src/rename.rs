//! Folder names are the address book. The native door moves a directory; it never writes a
//! transaction, repairs prose, or keeps an alias. The host supplies the one shelf resolution.
use crate::butler::{client, Config, Host, Result};
use reqwest::Url;
use serde::Deserialize;
use std::{
    ffi::CString,
    fs,
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub name: String,
    pub path: PathBuf,
    pub record_id: String,
    pub linking_records: usize,
}
#[derive(Deserialize)]
pub struct Row {
    pub name: String,
    pub path: PathBuf,
    pub seat: Option<String>,
    pub active: Option<String>,
}

pub async fn move_preview(host: &Host, page: &Url, trash: bool) -> Result<Preview> {
    if page.origin() != host.origin.origin() || !page.path().ends_with("/zoom/") {
        return Err(
            "Open a record before using its folder actions.".into(),
        );
    }
    let url = page.join(if trash { "trash-preview" } else { "rename-preview" }).map_err(|e| e.to_string())?;
    let response = client()
        .get(url)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(response.text().await.unwrap_or_else(|e| e.to_string()));
    }
    response.json().await.map_err(|e| e.to_string())
}

pub async fn rows(host: &Host) -> Result<Vec<Row>> {
    client()
        .get(host.origin.clone())
        .header("accept", "application/json")
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())
}

pub fn held_root(cfg: &Config) -> PathBuf {
    // The bundled child clears its environment. Honour an explicitly supplied XDG home in
    // tests as custody.ts does; never read the desktop process's inherited environment here.
    cfg.baseline
        .get("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(&cfg.baseline["HOME"]).join(".local/share"))
        .join("zettel/held")
}

/// A record id as the protocol actually writes one.
///
/// `recordIdOf` is `sha256(founding self-grant file bytes)` encoded **base64url** — 43 characters
/// over `[A-Za-z0-9_-]`, no padding (`sync-manifest.ts`: `createHash("sha256")…digest("base64url")`).
/// This guard used to demand 64 ASCII hex digits, which no real record has ever had, so every
/// held record was refused with "Rename requires a signed record inside this app's held folder."
/// The tests did not catch it because their fixtures built an id of the shape the guard wanted
/// rather than the shape the protocol emits — a fabricated fixture agreeing with a wrong guard.
/// Reported by Julian, 2026-09-13, on the first real use of the door.
pub fn is_record_id(id: &str) -> bool {
    id.len() == 43
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn destination(root: &Path, preview: &Preview, name: &str) -> Result<PathBuf> {
    if name.is_empty()
        || name.trim() != name
        || name.starts_with('.')
        || name.ends_with(".zettel")
        || name.chars().any(|c| c.is_control() || "/\\[]".contains(c))
    {
        return Err("Use one folder name without a leading dot, slashes, brackets, or the .zettel extension.".into());
    }
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let source = preview.path.canonicalize().map_err(|e| e.to_string())?;
    if source != preview.path
        || !source.starts_with(&root)
        || source == root
        || source.extension().and_then(|s| s.to_str()) != Some("zettel")
        || !is_record_id(&preview.record_id)
    {
        return Err("Rename requires a signed record inside this app's held folder.".into());
    }
    let dest = source
        .parent()
        .ok_or("record has no parent")?
        .join(format!("{name}.zettel"));
    // symlink_metadata also sees dangling symlinks. No kind of existing entry is replaceable.
    match fs::symlink_metadata(&dest) {
        Ok(_) => return Err("That folder already exists. Choose another name.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(dest)
}

pub fn stamp(path: &Path) -> Result<(u64, u64)> {
    let stat = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !stat.is_dir() {
        return Err("The record is no longer a directory.".into());
    }
    Ok((stat.dev(), stat.ino()))
}

pub fn move_folder(source: &Path, dest: &Path, expected: (u64, u64)) -> Result<()> {
    if stamp(source)? != expected {
        return Err("The folder changed while confirming; reopen it and try again.".into());
    }
    let from = CString::new(source.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let to = CString::new(dest.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    // A preflight exists check alone races another creator. macOS's exclusive rename makes
    // non-replacement part of the move itself, including for empty destination directories.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err(format!(
            "The folder was not renamed: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

/// Sync is keyed by identity, but its existing binding also carries a local directory. Prepare
/// that mutable config before moving anything, then publish it while the host holds this record’s writers. If
/// publication fails, put the folder back; callers must not restart over an unrolled-back move.
pub fn move_held(cfg: &Config, preview: &Preview, dest: &Path, expected: (u64, u64)) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let binding = held_root(cfg).parent().ok_or("held folder has no parent")?
        .join("sync").join(format!("{}.json", preview.record_id));
    let original = match fs::read(&binding) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Cannot read the sync binding: {e}")),
    };
    let Some(original) = original else { return move_folder(&preview.path, dest, expected); };
    let mut value: serde_json::Value = serde_json::from_slice(&original).map_err(|e| format!("Cannot read the sync binding: {e}"))?;
    let dir = value.get("dir").and_then(|v| v.as_str()).ok_or("The sync binding has no directory.")?;
    if Path::new(dir) != preview.path { return move_folder(&preview.path, dest, expected); }
    if value.get("recordId").and_then(|v| v.as_str()) != Some(&preview.record_id) {
        return Err("The sync binding does not match this record's identity.".into());
    }
    value["dir"] = serde_json::json!(dest);
    let temporary = binding.with_extension(format!("rename-{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
        .open(&temporary).map_err(|e| format!("Cannot prepare the sync binding: {e}"))?;
    let prepared = file.write_all(serde_json::to_string_pretty(&value).unwrap().as_bytes()).and_then(|_| file.sync_all());
    drop(file);
    let result = (|| {
        prepared.map_err(|e| format!("Cannot prepare the sync binding: {e}"))?;
        move_folder(&preview.path, dest, expected)?;
        if let Err(error) = fs::rename(&temporary, &binding) {
            move_folder(dest, &preview.path, expected).map_err(|rollback| format!("Sync binding could not be saved ({error}); folder rollback also failed ({rollback}). The host must stay stopped."))?;
            return Err(format!("The folder was put back because its sync binding could not be saved: {error}"));
        }
        Ok(())
    })();
    // This is our own temporary host-config file, never a record transaction.
    if temporary.exists() { let _ = fs::remove_file(temporary); }
    result
}

#[derive(Deserialize)]
struct MoveToken { token: String }

async fn move_request(host: &Host, body: serde_json::Value) -> Result<serde_json::Value> {
    let response = client().post(host.origin.join("/.well-known/zettel/record-move").map_err(|e| e.to_string())?)
        .json(&body).timeout(Duration::from_secs(60)).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let value: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() { return Err(value["error"].as_str().unwrap_or("The host could not prepare Rename.").into()); }
    Ok(value)
}

/// Returns only after the host has reconciled the folder, including a refused native move.
pub async fn move_live(cfg: &Config, host: &Host, preview: &Preview, dest: &Path, expected: (u64, u64)) -> Result<()> {
    let prepared = move_request(host, serde_json::json!({ "action": "prepare", "source": preview.path,
        "destination": dest, "recordId": preview.record_id })).await?;
    let token: MoveToken = serde_json::from_value(prepared).map_err(|e| e.to_string())?;
    let moved = move_held(cfg, preview, dest, expected);
    if moved.is_err() && stamp(&preview.path).ok() != Some(expected) {
        return moved; // A failed rollback must keep the host's writers held.
    }
    let finish = serde_json::json!({ "action": "finish", "token": token.token });
    // Finish is idempotent: a lost response must not strand a successfully moved folder.
    if move_request(host, finish.clone()).await.is_err() {
        move_request(host, finish).await.map_err(|e| format!("Rename could not reconnect the record. Reopen Colophon: {e}"))?;
    }
    moved
}

pub fn renamed_url(host: &Host, row: &Row, old: &Url) -> Result<Url> {
    let mut url = crate::tray::record_url(host, &row.name)?;
    // The old query may carry a path-specific seat. Consult the refreshed shelf instead.
    url.set_query(None);
    if let Some(seat) = &row.seat {
        url.query_pairs_mut().append_pair("as", seat);
    }
    url.set_fragment(old.fragment());
    Ok(url)
}

pub fn name_changes(
    before: &[Row],
    after: &[Row],
    source: &Path,
    dest: &Path,
) -> Vec<(String, String)> {
    before
        .iter()
        .filter_map(|old| {
            let path = if old.path == source { dest } else { &old.path };
            let new = after.iter().find(|row| row.path == path)?;
            (new.name != old.name).then(|| (old.name.clone(), new.name.clone()))
        })
        .collect()
}
