# Colophon 0.13.0

Published on 2026-09-21 from `7f8adfe5`, with CLI `0.168.0`. `main` was **not** pushed before
publication (no push was requested for this release).

## Release notes

- Reply and finish a conversation in one step: the caret beside Send offers “Send and resolve”. The separate Resolve link is gone.
- Click a reply to mark it read. Read replies fade to a softer ink; unread replies stay full strength.
- The line under the reply box only appears when a conversation is waiting on you.
- Opening a record no longer waits while your folders are scanned.
- An unreachable relay no longer retries every two seconds in the background; Colophon backs off and reconnects on its own when the relay returns.

Copy checked against the changelog guard **by hand, without Jev** — the `typesafe-ai` skill was
not available in the session that prepared this release. That is a weaker review than 0.12.1 got
(Jev moved those bullets from ~0.6 to 0.84–0.88), and it is recorded here rather than implied.
CLI-only surface is deliberately absent from the app notes: the `serve --status` sync listing,
dormant bindings and the slow-root notice are in the CLI changelog. The staged and published
manifests contain these exact five bullets.

## Relay

Not updated. The backoff change is entirely client-side; nothing relay-facing changed since 0.12.0.

## Verification

- Two independent causes of one symptom shipped together. A configured root holding 24,600
  directories cost 2046ms a walk and `refreshed()` walked on every listing (0.167.0); and the SSE
  subscription loop retried a dead relay on a flat 2s timer with no ceiling — one expired demo
  tunnel logged 324,981 retries and a duplicate record ID 161,720 refusals into a 113 MB butler
  log (0.168.0). Either alone held the butler at 100% while idle.
- The backoff work is pinned by 23 tests across `sync-backoff`, `sync-health`, `sync-subscription`
  and `sync-trouble-status`. The retry policy was proven red-first by mutation: restoring the old
  flat-2s behaviour fails 5 of 6 subscription tests, and the listener-leak gate catches all 25.
- Reconciled against a second worktree branched from `main` with mirrored `node_modules`: 13
  zettel-cli failures, a hang in `sync-tracer.test.ts` and 1 butler failure are environmental (a
  worktree has no build) and identical on both sides. Zero regressions. The comparison caught one
  real regression (`gate 4b`) that a primary-checkout baseline would have hidden, and a latent
  test-isolation bug — `serve-stable-port.test.ts` subscribed to the developer's own sync
  bindings, so its result depended on whose machine ran it. Both fixed before merge.
- `dist-build.sh` (run by Julian): Developer ID signing, notarization, stapling and Gatekeeper
  assessment passed for app and DMG; the updater archive verified against the shipped public key.
- Staged privately at `/root/colophon-stage-0.13.0`; every file matched its local SHA-256. Public
  downloads matched again from outside the server, and the downloaded DMG's ticket validated.
  Note: `stapler validate` on the app *inside* a downloaded DMG always reports no stapled ticket —
  the DMG carries it. Verified identical on the live 0.12.1. `spctl -a -t install` is the check
  that matters, and it returned **accepted / source=Notarized Developer ID**.
- Feed switch (run by Julian): locked atomic rename, 0.12.1 → 0.13.0. The previous feed is saved at
  `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.13.0.json`. The live
  manifest is byte-identical to the staged one, served `Cache-Control: no-store`; 0.11.0, 0.12.0
  and 0.12.1 downloads remain.

Not done: install from the public DMG on a second Mac, and a native update-and-restart. The
backoff change alters long-running butler behaviour that only shows over hours, and no installed
app has yet run it.

## Signed artifacts

```text
5323f028f9e90471350495ec666688329dea1475edd41cb94606b6029a452340  Colophon-0.13.0-arm64.dmg
258f7eccc0543d752eed573d2874661c3716a863ca1abf360cd4d43e1536e152  Colophon.app.tar.gz
0e5bd950ee2c507ec15aed38b15dcd6d7437995d86a416900bfc3fbfd3b32780  Colophon.app.tar.gz.sig
19e9dc423e95ebf1b10078cc462c834c8c4fde7a24bebc159c93d9e59a9a4a11  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.13.0/Colophon-0.13.0-arm64.dmg).
