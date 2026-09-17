# Attachment status and Retry

Branch: `codex/attachment-feedback`. CLI version: `0.161.0`.

Files and images show “Syncing…” while loading, then a short unavailable message and Retry
if loading fails. File links wait for a successful HEAD check before allowing a native download.
The host handles HEAD without reading the full file into memory and waits on its existing
attachment sync when bytes are missing. No new relay API or dependency is required.

Editable documents, reply editors, the classic pane, the shell margin and the conversation
view use the same status helpers. Attachment-arrival events and reconnects retry failed files
and images. Status changes do not write transactions or replace captions.

## Verification

- 185 frontend checks passed across attachment rendering, file ingest, the reply pane, margin,
  shell boot, conversation view, figure selection and resizing, and saved reply rendering.
- 36 host, attachment-sync and CLI version checks passed.
- A real WebKit check exercised a delayed HEAD, keyboard activation while unavailable, a failed
  lazy image followed by Retry, and a successful native file download without page navigation.
- All four TypeScript projects and the bundled CLI/web build passed.
- A conversation test used a fixed timestamp against the live clock and had aged out of its
  expected relative wording. That test now pins its clock; product timestamp behavior is unchanged.

The existing transfer checks cover encrypted and clear records, replies, interrupted uploads
and automatic recovery. A physical two-Mac offline/reconnect check remains manual. This slice
has not been deployed or released; the production relay and installed app were not changed.
