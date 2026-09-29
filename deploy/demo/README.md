# Nik demo — 16 September 2026

The DMG was notarized by Apple on 16 September 2026. Its ticket is stapled and
validated; Gatekeeper accepts it as **Notarized Developer ID**.

## Install on Nik's Apple silicon Mac

The delivery kit contains **Colophon-0.5.43-arm64.dmg**, this guide, a checksum,
and a private **nik-invite.json**. The app includes Node and CLI 0.151.1 (build
`3d55418a`); Nik does not need Node, npm, a repository checkout or a terminal install.

1. Open the DMG and copy **Colophon.app** to **Applications**.
2. Launch Colophon. At first setup, use the exact name **nik** and select a document
   folder (the default is fine). Leave Colophon running.
3. In Terminal, change to the folder containing `nik-invite.json`, then paste:

```sh
"/Applications/Colophon.app/Contents/MacOS/node" --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
const invite = JSON.parse(readFileSync('nik-invite.json', 'utf8'));
const note = JSON.parse(readFileSync(`${homedir()}/.local/state/zettel/server.json`, 'utf8'));
const host = `http://127.0.0.1:${note.port}`;
const info = await (await fetch(`${host}/.well-known/zettel`)).json();
if (info.seat !== 'nik') throw new Error('Set your name to nik in Colophon before joining.');
const res = await fetch(`${host}/.well-known/zettel/mcp`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'zettel_join', arguments: { blob: invite.blob, name: invite.record },
  } }),
});
const body = await res.json();
if (!res.ok || body.error || body.result?.isError) throw new Error(JSON.stringify(body));
console.log(body.result.content[0].text);
console.log(`Joined ${invite.record}. Open it from Colophon's shelf.`);
JS
```

4. Open **Nik demo 2026-09-16** from Colophon's shelf. Julian's host must be online to
   admit the join; it may take a few seconds before editing is available.

Keep this installation's data: the invitation binds Nik's seat to this machine's key.
Join only on Nik's actual laptop. The invitation is private; do not post it publicly.

## Prepare on Julian's host

The supplied kit already has its record and invitation. The creation steps below are
for preparing a fresh demo; do not rerun them for this kit.

The installed host must run the same build. Check `/.well-known/zettel` for
`version: 0.151.1` and `build: 3d55418a`; a newly built binary doesn't update an already
running host. Quit/relaunch the app or stop/restart the owning CLI before the meeting.

1. Confirm the preparing agent's name with Julian (proposed: `agent/demo`).
2. Introduce it through local MCP: `zettel_introduce` with that `seat` and
   `purpose: "prepares and checks the Nik demo"`.
3. Check `/.well-known/zettel/staff`: `archivist/claude` must appear under `introduced`.
4. Create a fresh record and invitation, with stdout kept private:

```sh
umask 077
node deploy/demo/prepare-demo.mjs \
  --name='Nik demo 2026-09-16' --seat=agent/demo \
  --agent=archivist/claude --guest=nik \
  --host=http://127.0.0.1:9388 --relay=https://relay.colophon.news \
  > /private/tmp/nik-invite.json
```

The script creates a sealed record, seeds a paragraph and thread, grants the existing
agent seat, shares through the public relay, then mints the invite. It writes only as the
preparing agent. A grant is sufficient for mentions; a fabricated first reply from that
agent is unnecessary. The host's human seat is admitted automatically at birth.

Copy `nik-invite.json` into the private delivery kit. Never commit it. If a step fails,
inspect the partial record; rerunning with the same name refuses, and previous writes
remain in the append-only record.

## Five-minute meeting sequence

1. Nik joins. Both open the same sealed record and see the seeded text.
2. Each adds their own sentence; confirm it appears on the other laptop.
3. Nik replies in the demo thread and mentions `@archivist/claude`, requesting one
   concrete improvement to the opening sentence.
4. Confirm the real archivist answers on both laptops. Accept its suggestion through
   the editor; confirm the accepted text on both sides.
5. Leave idle, then add a sentence. Close/reopen Nik's host and confirm catchup.

Attachments can be demonstrated locally in the main editor and replies. File cards
sync, but attachment bytes do not yet travel through the relay; cross-laptop downloads
are outside this demo. Keep the live editing scene to small edits: a lower-sorting seat
cannot remove text stamped by a higher one (`julian < nik`). If the editor says
“not removed”, reload and let the author of the surviving text repair it.

## Repeat the automated rehearsal

From the repository root (Node 22.18+):

```sh
node deploy/demo/rehearse.mjs /absolute/path/zettel-0.151.1.tgz
```

This installs the exact tarball into two fresh isolated homes, creates a synthetic
sealed record, and checks public-relay join, concurrent writes, replies, a remote mention
and scripted answer, suggestion acceptance, idle delivery and restart catchup. It leaves
its files at the printed temporary path and stops only its own host processes.
It does not consume the real Nik invitation, run an LLM, test the browser UI, or substitute
for installation and connectivity on Nik's physical laptop.
