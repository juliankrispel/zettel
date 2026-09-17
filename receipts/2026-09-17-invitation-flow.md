# Colophon invitation flow

Implemented on `codex/invitation-flow`, based on `1e2ee823`. Desktop 0.7.0 is unreleased; bundled CLI 0.152.0. No release-channel publication or installed-app replacement in this slice.

## Flow

- Open a record’s **⋯ → People…**, name a person and **Copy invitation**. Enter stages the row; copying reserves the invitation through the existing share/invite protocol. The inviter never generates the recipient’s key.
- A recipient with Colophon installed opens `colophon://join#…`. macOS delivers it to Rust through Tauri’s native `Opened` event. The native dialog names the document, inviter and promised name, with **Open as …** and **Not me**.
- First launch uses the invitation’s name and existing/default folder. Joining stores a record-specific name; an established global name remains unchanged.
- Admission waits for the inviter to countersign the recipient’s own key. Reopening uses the existing local copy. A failed join-claim request preserves the pending copy for retry. Revoked names and invitations already claimed on another host refuse before a new copy is created.
- The native receiver keeps the blob out of the webview URL and logs. Only the loopback join request carries the blob; relay requests carry the existing key-bound proof. The invitation HTTP door rejects foreign origins. The served page’s content policy restricts resource/network connections to the local host.

The default relay is `https://relay.colophon.news`. A host can override it with `{"relay":"https://…"}` in its config directory’s `sharing.json` (normally `~/.config/zettel/sharing.json`). Existing records retain their existing relay and sealed/clear regime. The relay answered HTTP 200 at its identity endpoint on September 17; no test record was published there.

## Verification

- 140 focused Node checks: invitation HTTP flow, share/invite/join, clear and sealed sync, host pages and version consistency. Includes failed-claim retry, concurrent reopening, second-host refusal, revocation, real writes and a relay-body check excluding the secret and sealed prose.
- 37 native checks passed; two existing opt-in packaged-release checks remain skipped. Includes native parsing, hostile input refusal and loopback transport with a clean destination URL.
- CLI and newsprint typechecks passed.
- People browser flow passed in Chromium and WebKit with actual `clipboard.write` and promised Blob data. Chromium uses test-granted clipboard permission. The staged name and keyboard focus survive refresh; membership changes display; Escape returns to the document.
- Existing conversation-popover interaction passed in both browsers. Attachment upload/download, sent replies and reload passed in Chromium/WebKit for both zoom and classic pages (four distinct combinations; eight runs).
- Actual native cold-launch rehearsal used a disposable app identifier, isolated home, local inviter and local relay. **Open as nik** bypassed ordinary setup, opened the sealed document and accepted native typing. One local record and the per-record name were verified; no full invitation blob appeared in recipient files.
- A repeated link was delivered to that running app, but desktop automation subsequently returned `cgWindowNotFound` for both the test app and Finder. The final warm-open visual and native clipboard checks were not completed. Reopening and key ownership are covered by HTTP/native transport tests. Disposable processes were stopped and the temporary URL-handler registration removed.

One additionally selected old browser test, `staff legacy note replies each retain their one-edit group; bad attachments write nothing`, refused its unintroduced `archivist/claude` fixture before reaching the UI in both browsers. That test was not changed; the dedicated file-attachment tests passed.

## Deferred

The website bridge/download page for recipients without Colophon is a separate slice. Founder-only invitation controls reflect the existing countersign protocol. A joining recipient needs the inviter online; after 45 seconds the app explains that admission is pending and that the invitation can be reopened later.
