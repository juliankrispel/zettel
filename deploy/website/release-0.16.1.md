# Colophon 0.16.1 — the speed work

**Live 2026-09-27.** Switched from 0.16.0. Sidecar carries CLI **0.176.3**.

## What shipped

Four days of performance work across five CLI versions, all of it speed or fixes — nothing new
is user-facing, which is why this is a patch.

| the person notices | what it was | measured |
|---|---|---|
| first keystroke no longer stalls | every block in a list rebuilt on one keystroke | 501 rebuilds in a 500-item list → 1 (0.175.1) |
| large boards open ~2x faster | no cache; every open replayed the whole log | 1176 → 609ms, 2955-txn board (0.176.0) |
| unchanged reread near-instant | the host re-derived its reading per request | 268–512x (0.176.2) |
| shelf refreshes ~2x faster | the sweeper did not use the cache | 3722 → 1623ms, 38 records (0.176.1) |
| saving does less work | one landing folded the chain 8 times | 8 → 4 folds (0.176.1, 0.176.3) |

Deliberately not in the dialog copy: the snapshot cache's on-disk location
(`$XDG_STATE_HOME/zettel/snapshots`). Real, documented in the CLI changelog, but a desktop reader
cannot act on it.

## Verification

- `spctl -a -vvv -t install` → **accepted / source=Notarized Developer ID**
- Sidecar: `zettel 0.176.3 (2b2afe10)` — the merge that carried the version bump
- `Colophon.app.tar.gz` fetched from colophon.news hashes `33155cc7…`, identical to the build
- Signature `0a054843…`, DMG 54,392,860 bytes, both identical
- Live manifest: `0.16.1`, `cache-control: no-store`
- Before the switch: CLI 1810/1810, collaboration+editor-core+model 732/732, typecheck-all clean

## Two process facts, corrected today

**The build is no longer classifier-blocked.** Prior notes said both the build and the feed switch
had to be run by hand with `!`. Asked directly, both went through. The note has been corrected;
try the step rather than assuming the denial.

**A wasted build, and the rule that prevents the next one.** The first build produced
`Colophon-0.16.0` — colliding with the live release — because it ran before the version bump was
merged. The cause was handing over a runnable build command in the same message as "may I merge
the bump first?". **The version must be in the tree the build will run in before the command
exists anywhere.** Nothing was uploaded; the cost was one build.

## Rollback

One move, no rebuild:

```
mv /var/lib/docker/volumes/caddy-config/_data/colophon-website/releases/latest.json.prev-0.16.0 \
   /var/lib/docker/volumes/caddy-config/_data/colophon-website/releases/latest.json
```

The 0.16.0 payload is untouched; only the manifest moved.

## Still owed

Never done for any release, including this one: installing from the public DMG on a second Mac,
and confirming a native update-and-restart from inside the app.
