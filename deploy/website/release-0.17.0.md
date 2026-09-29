# Colophon 0.17.0 — agents are brought, not run

**Live 2026-09-29.** Switched from 0.16.1. Sidecar carries CLI **0.177.0**.

## What shipped

Board row 180. Colophon no longer starts agents. You bring one: it connects through the MCP door,
holds its seat with `zettel_wait`, and a mention of that seat is delivered to it. 137 files,
11,551 deletions — the in-app runner, the staff page and the notebook all go.

The update dialog shows only the two things a Colophon user meets:

- The Hire command is gone. Introduce an agent from the `@` menu inside a record instead, and
  connect it yourself.
- Quitting now tells you what actually happens: agents holding a seat on this Mac are
  disconnected, and people on other machines keep their copy and stop receiving your changes.

**Copy review:** both bullets read against the changelog copy guard before building, and the
staged `notes` re-read and confirmed identical before the switch. The quit warning was itself
rewritten twice — first from what `request_quit` does rather than from the old sentence, then
again because "anyone reading them will be disconnected" is a claim about other machines. Records
are local-first, so a relay peer keeps their copy and stops receiving changes; the host cannot see
their reading and must not narrate it.

Deliberately not in the dialog: the four retired CLI verbs, the ignored `runners.json`, the
retired notebook, and grant-at-send from the margin. All are in the CLI changelog (0.177.0); none
is something a Colophon user acts on from this dialog.

## Verification

- `spctl -a -vvv -t install` on the DMG → **accepted / source=Notarized Developer ID /
  origin=Developer ID Application: Julian Krispel (G6WUW3HS3H)**; same for the `.app`;
  `xcrun stapler validate` → "The validate action worked!"
- Bundle version `0.17.0`; sidecar **`zettel 0.177.0 (11a2a647)`** — the pushed HEAD
- **The shipped bundle was exercised, not just inspected:** all four retired verbs refuse by name
  when run from inside `Colophon.app/Contents/Resources/zettel-dist/zettel.js`
- Fetched from colophon.news **after upload, from outside the server**: `Colophon.app.tar.gz`
  sha256 `8e0ae9b80237d5b7…` and `Colophon-0.17.0-arm64.dmg` sha256 `be31c3e54b1c104b…`, both
  identical to the local build; `.sig` byte-identical by `diff`
- The build's own `updates::tests::release_archive_verifies_with_the_shipped_public_key` passed
  against that archive, and the fetched copy is byte-identical to it
- Live manifest `0.17.0`, `cache-control: no-store`; `releases/0.16.1/` still HTTP 200
- Before the switch: CLI **1,589 pass / 0 fail** across 178 files on the merged tree
  (`sync-tracer` excluded, board row 182), `typecheck-all: clean`, `cargo check` clean with one
  pre-existing warning

## A wasted build, prevented

The 0.16.1 receipt records a build thrown away because it ran before the version bump was merged,
and the rule it left: *the version must be in the tree the build will run in before the command
exists anywhere.*

That rule caught a live instance here. The 0.17.0 bump moved `Cargo.toml` and the CHANGELOG and
**missed `tauri.conf.json`** — which is the version Tauri stamps into the bundle and the one
`release.mjs` reads. Left alone it would have built 0.17.0's code and shipped it as **0.16.1**,
*self-consistently*: `Info.plist` derives from the same file, so `release.mjs`'s own equality
check would have passed. Every user already on 0.16.1 would never have been offered it, and the
feed would carry two different builds under one number. Found by checking all three version
locations before writing any build command — which is what the rule asks for, and it is worth more
than the wasted build it was written about, because this failure would have shipped rather than
failed loudly.

## Two stale notes in the runbook

- `apps/desktop/signing/README.md` says to store the notary profile as `colophon-notary`. The
  profile that exists and works on this Mac is **`colophon`** — which `deploy/website/README.md`
  already states correctly. Corrected in this commit.
- The updater key at `~/.tauri/colophon-updater.key` unlocks with an **empty** passphrase. Worth
  knowing, because the alternative is discovering it at the end of a twenty-minute build; it was
  verified here by signing a throwaway file first.

## Rollback

One move, no rebuild:

```
mv /var/lib/docker/volumes/caddy-config/_data/colophon-website/releases/latest.json.prev-0.16.1 \
   /var/lib/docker/volumes/caddy-config/_data/colophon-website/releases/latest.json
```

The 0.16.1 payload is untouched; only the manifest moves.

## Still owed

Unchanged from 0.16.1, and now one release older: **nobody has installed from the public DMG on a
second Mac, or confirmed a native update-and-restart from inside the app.** This release makes
that gap sharper than usual, because the update dialog's copy changed and the Hire command it
mentions is gone — the one surface a second Mac would have checked.

Also unverified for this release: no Playwright e2e has run since Task 7 of the slice, so the
documentation sweep and the last three tasks are unmeasured there. See
`receipts/2026-09-29-retire-in-app-runners.md`.
