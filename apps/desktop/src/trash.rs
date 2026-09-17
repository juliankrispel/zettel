//! Remove one local directory using macOS Trash; never delete transaction files.
use crate::{butler::{Config, Result}, rename::{self, Preview}};
use std::{fs, path::Path};

pub fn validate(cfg: &Config, preview: &Preview, expected: (u64, u64)) -> Result<()> {
    let path = &preview.path;
    if path.canonicalize().map_err(|e| e.to_string())? != *path
        || path.extension().and_then(|s| s.to_str()) != Some("zettel")
        || !path.join("base.json").is_file()
        || rename::stamp(path)? != expected
    {
        return Err("The record's folder changed. Reopen it before moving it to Trash.".into());
    }
    // Match bindings by directory, even if a damaged birth no longer supplies an id.
    // Otherwise sync could recreate the trashed record when the host restarts.
    let sync = rename::held_root(cfg).parent().ok_or("No state folder")?.join("sync");
    let bindings = match fs::read_dir(sync) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Cannot read sync settings: {e}")),
    };
    for entry in bindings {
        let binding = entry.map_err(|e| e.to_string())?.path();
        if binding.extension().and_then(|s| s.to_str()) != Some("json") { continue; }
        let bytes = fs::read(binding).map_err(|e| format!("Cannot read sync settings: {e}"))?;
        let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("Cannot read sync settings: {e}"))?;
        let dir = value.get("dir").and_then(|v| v.as_str()).ok_or("Cannot read sync directory.")?;
        let dir = Path::new(dir);
        if dir == path || dir.canonicalize().ok().as_ref() == Some(path) {
            return Err("This record is connected to a relay. Moving connected records to Trash is not supported yet; you can archive it instead.".into());
        }
    }
    Ok(())
}

pub fn move_to_trash(cfg: &Config, preview: &Preview, expected: (u64, u64)) -> Result<std::path::PathBuf> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    validate(cfg, preview, expected)?;
    let path = preview.path.to_str().ok_or("The record path is not UTF-8.")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    let mut destination = None;
    NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, Some(&mut destination))
        .map_err(|e| format!("The record was not moved to Trash: {e}"))?;
    let path = destination.and_then(|url| url.path()).ok_or("Moved to Trash, but macOS did not return its location.")?;
    Ok(std::path::PathBuf::from(path.to_string()))
}

pub fn confirm(preview: &Preview) -> Result<bool> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSAlert;
    use objc2_foundation::NSString;
    let mtm = MainThreadMarker::new().ok_or("Trash confirmation requires main thread")?;
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(&format!("Move “{}” to Trash?", preview.name)));
    alert.setInformativeText(&NSString::from_str(&format!(
        "Only this local record will move to the Mac’s Trash:\n{}\n\nYou can recover it from Trash. Other copies stay where they are. {} records link here; those links may stop working.\n\nMoving this record will stop running staff sessions.",
        preview.path.display(), preview.linking_records)));
    alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    alert.addButtonWithTitle(&NSString::from_str("Move to Trash"));
    Ok(alert.runModal() == 1001)
}
