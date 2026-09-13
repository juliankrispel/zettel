fn main() {
    // THE ONE COMMAND THE READING PAGE MAY CALL, declared so its permission exists.
    //
    // A Tauri v2 command reached from a REMOTE origin — and this app's page is remote, served over
    // loopback by the bundled host — is refused unless a capability grants it. Naming it here
    // autogenerates `allow-request-rename` / `deny-request-rename` under `permissions/`, which is
    // what `capabilities/desktop-titlebar.json` grants to the library window alone.
    //
    // The command takes no arguments and carries no authority: it opens the same native sheet the
    // tray item opens, and the person still confirms there. The page cannot name a destination and
    // cannot skip the confirmation.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["request_rename"])),
    )
    .expect("failed to run tauri-build");
}
