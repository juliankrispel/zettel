# Colophon 0.14.0

Published on 2026-09-24 from `12bbb34b`, with CLI `0.173.1`. `main` was **not** pushed before
publication (no push was requested for this release). 55 commits since 0.13.0.

## Release notes

- Answer a question card: each option has a Choose button again, and choosing records the decision in the conversation.
- Images already on screen no longer reload while you type near them, and an image still loading no longer restarts and shoves the text below it around.
- Code in a reply wraps instead of running past the edge of the conversation, and looks like code again. A long unbroken line scrolls sideways rather than being cut off.
- Typing in a list item that has items nested under it no longer makes text flicker at the start of the line.
- The @-mention list opens wherever the reply box is, stays inside the pane, and follows the option you arrow to.
- Add a caption to an image in a reply: hover it and press “+ Caption”, the same way it works in the document.
- Hovering a reply no longer pops a grey system tooltip, and a reply with no time of its own shows one when you hover it.
- Agents you work with can read one conversation, or only what changed since they last looked, instead of the whole record each time — so they answer sooner.

Copy checked against the changelog guard **by hand, without Jev** — the `typesafe-ai` skill was
not available in the session that prepared this, as with 0.12.1 and 0.13.0. The agent-side read
work (`zettel_read` `since`/`thread`/`threads`, the `zettel_wait` contract, `read --changes`) is
CLI surface and stays in that changelog; one line about agents answering sooner is the part a
person notices. The staged and published manifests carry these exact eight bullets.

## Three of these close bugs from the owner's own roadmap board

Images reloading while typing, code escaping the view, and — through 0.169.4 — one cause of text
flickering at the start of a line, which is the "shadow text" on that board. **The flicker is
named as one cause, not as fixed.** Its trigger is a list item with items nested under it; an
investigation the same week failed to reproduce the symptom in either Chromium or WebKit using
plain paragraphs and flat lists, with a detector proven to catch an injected flash, so the shape
mattered and the earlier hunt tested the wrong one. A separate real defect found during that
hunt — a projection shadow container accepts stray text and renders it at the start of the block,
its "cannot capture a caret" claim having no DOM-level test — is NOT fixed here and is logged
independently. Confirmation that the flicker is gone needs use, or an in-app recorder.

## Relay

Not updated. Nothing relay-facing changed since 0.12.0.

## Verification

- `dist-build.sh` (run by Julian): Developer ID signing, notarization, stapling and Gatekeeper
  assessment passed for app and DMG; the updater archive verified against the shipped public key.
  The bundled sidecar reports `zettel 0.173.1 (12bbb34b)`, so the read work is in this build.
- The efficiency work is measured, not asserted: through the live MCP door a busy board's
  `view:"body"` was 385 KB, of which 373 KB was comment threads and 67% of those threads were
  resolved. `since` returns 221 B against 48,987 B on a 400-block record (222x); `thread` reads
  one conversation and its anchor block.
- Staged privately at `/root/colophon-stage-0.14.0`; every file matched its local SHA-256. Public
  downloads matched again from outside the server and the downloaded app was accepted by
  Gatekeeper as a Notarized Developer ID build. (`stapler validate` on the app INSIDE a
  downloaded DMG always reports no ticket — the DMG carries it; `spctl` is the check that counts.)
- Feed switch (run by Julian): locked atomic rename, 0.13.0 → 0.14.0. The previous feed is saved
  at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.14.0.json`. The live
  manifest is byte-identical to the staged one, served `Cache-Control: no-store`; 0.12.0, 0.12.1
  and 0.13.0 downloads remain.

Not done: install from the public DMG on a second Mac, and a native update-and-restart. Two
changes in this release have no real-app confirmation yet and want the owner's eye — pressing
Choose on a live question card, and typing in a nested bullet to see whether the flicker is gone.

## Signed artifacts

```text
a5a1dda8a68948c621c7603f3694161ca88bbcd6721148095e668e0a2cef34f9  Colophon-0.14.0-arm64.dmg
6e184c7f22d37406cc0a7d2d45b1c6f608f56a343fbf8586886b04757cc2e89e  Colophon.app.tar.gz
21a271f87a87c2d44f6c8a5f42c0e0d232d7a79dfcfbf0ead5922fc758fa3a95  Colophon.app.tar.gz.sig
bb7fe749f527ea12067650e562d56c68fc348e97c58d7948081054c58e5e4bb3  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.14.0/Colophon-0.14.0-arm64.dmg).
