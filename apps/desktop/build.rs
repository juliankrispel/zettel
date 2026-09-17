fn main() {
    // THE ONE COMMAND THE READING PAGE MAY CALL, declared so its permission exists.
    //
    // A Tauri v2 command reached from a REMOTE origin — and this app's page is remote, served over
    // loopback by the bundled host — is refused unless a capability grants it. Naming it here
    // autogenerates `allow-request-rename` / `deny-request-rename` under `permissions/`, which is
    // what `capabilities/desktop-titlebar.json` grants to the library window alone.
    //
    // Both commands let the READING PAGE ask for an act the trusted process performs — ruled by
    // Julian on 2026-09-13 ("I'd prefer controls that are entirely in app and don't feel
    // disjointed"). `request_rename` may now carry the destination the page collected, and
    // `request_hire` the name and runner; neither carries authority, because every validation and
    // every command line stays on this side. The capability file admits only the loopback library
    // window, so no other origin can reach either.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["request_trash", "request_rename", "request_hire", "request_mention_hire"]),
        ),
    )
    .expect("failed to run tauri-build");
}
