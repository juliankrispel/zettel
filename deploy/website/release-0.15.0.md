# Colophon 0.15.0

Published on 2026-09-24 from `1481f403`, with CLI `0.174.0`. `main` was **not** pushed before
publication (no push was requested for this release). 66 commits since 0.14.0's build point.

## Release notes

- The shelf says which records moved while you were away: a mark beside every record someone else has changed, and beside one this device has never opened. Hover a row and it says who changed it and when.
- Walk a record's changes: hover a changed row and press “Show changes →”. Colophon opens the record and steps you from one changed passage to the next with ↓ and ↑.
- While you walk, the change is shown in the passage itself — removed words struck through, added words underlined — instead of beside it.
- Nothing is marked as reviewed until you say so. ✓ marks the record's changes reviewed and clears its mark; ✕ closes the walk and leaves every mark as it was, so a review you break off starts again rather than half-vanishing.
- “Dismiss”, beside Show changes, marks a record's changes reviewed without opening it.
- Group the shelf into sections by arranging `shelf.zettel`. A collapsed section stays collapsed on that device and shows its count.
- Leave a reply review with “Close review” and keep your place.
- A `[[record name]]` in a reply is now a link that opens that record. A name matching nothing, or more than one record, stays plain text and explains itself on hover.
- Hovering the dot in the top bar also says how many other records have changed.
- Edits read by the word rather than the letter, so a small correction no longer strikes out the middle of a word, and a passage someone rewrote shows its two versions whole.
- After this update, agents reading your records take one fresh reading: a reading made before the update is refused once, and the next one works.

The staged manifest's `notes` were compared to the changelog entry programmatically and are
**byte-identical**, eleven bullets. Copy was checked against the changelog guard **by hand,
without Jev** — the `typesafe-ai` skill was not available in the session that prepared this, as
with 0.12.1, 0.13.0 and 0.14.0.

Every label quoted in these notes was read out of the shipping source rather than the spec, which
had drifted: the spec's stepper line ("Next change ↓ · Close changes") was superseded by the glyph
controls, so the bullets name ✓ and ✕ as `change-review-mount.ts` labels them.

## The headline is one slice, not a fix pass

`docs/superpowers/specs/2026-09-18-change-awareness-design.md`, five slices, merged across
`cc/change-awareness` and its sub-branches. The shelf gained marks, sections and a hover sentence;
the walk gained a stepper whose diff renders **in the record** through `renderInert` rather than in
a bubble beside it. Two owner's rulings landed late and are visible in the notes above:
**reviewing is not accepting** (walking marks nothing; only ✓ writes), and **the walk shows what
you have not read, never history** (a version-history surface stays out, because an inbox that
also audits stops emptying).

Also in this range, and user-visible: word-granularity diff reading (CLI 0.173.3) and canonical
serialization (CLI 0.174.0), whose one-time upgrade cost is the last bullet above.

## Relay

Not updated. Nothing relay-facing changed since 0.12.0.

## Verification

- `dist-build.sh` (run by Julian): Developer ID signing, notarization, stapling and Gatekeeper
  assessment passed for app and DMG. Notary submissions `6865c362` (app) and the DMG's, both
  **Accepted**. The bundled sidecar reports `zettel 0.174.0 (1481f403)`.
- Bundled Node carries `allow-jit` and `allow-unsigned-executable-memory` under Team
  `G6WUW3HS3H`, so the hardened runtime does not break the sidecar.
- The updater archive verified against the shipped public key in-build, and **again after
  download** — `release_archive_verifies_with_the_shipped_public_key` against the fetched
  `Colophon.app.tar.gz`, whose installed host printed `zettel 0.174.0 (1481f403)`.
- Uploaded to `releases/.incoming-0.15.0/` and renamed into `releases/0.15.0/` only after the
  three remote SHA-256 sums matched the local ones, so a partial transfer could never occupy a
  published version path. The move refused to run if `0.15.0/` already existed; it did not.
- **Checked from outside the server**: all three files fetched over HTTPS from
  `colophon.news/releases/0.15.0/` matched their local SHA-256 sums exactly. The app inside the
  downloaded DMG reports version 0.15.0 and is accepted by Gatekeeper as
  `source=Notarized Developer ID`, origin `Developer ID Application: Julian Krispel (G6WUW3HS3H)`.
  (`stapler validate` on the app INSIDE a downloaded DMG always reports no ticket — the DMG
  carries it; `spctl` is the check that counts.)
- `index.html` and `mark.svg` were **not** re-uploaded: the built copies hash identically to the
  published ones, so there was nothing to change.
- Feed switch (run by Julian): locked atomic rename, 0.14.0 → 0.15.0. The previous feed is saved
  at `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.15.0.json` and still
  reads 0.14.0. The live manifest is **byte-identical** to the staged one
  (`a405ee62ab70637f…`), served `Cache-Control: no-store`. 0.13.0 and 0.14.0 downloads remain
  reachable for rollback.
- Before the build: `node scripts/typecheck-all.mjs` → `typecheck-all: clean`, 0 counted errors,
  re-run on the merged tree after `cc/apply-split` landed on main mid-preparation; `cargo test`
  → 40 passed, 0 failed, which covers the tests that parse `tauri.conf.json` and therefore
  exercise the version bump; `cargo metadata --locked` confirmed the lockfile.

## Signed artifacts

```text
53e4087893fa74505ca5730fa5056126bae4875ffdf0a1a2a1d042072a7516e9  Colophon-0.15.0-arm64.dmg
cee0f1312d7e5c60d754a62b79f2ba1b4d639655f8fb7ab86cc9d22c3ea5e4f4  Colophon.app.tar.gz
f3f298f5322cab4cb620849829179ca0796b6c97d29421b86eccc1806d33d30d  Colophon.app.tar.gz.sig
a405ee62ab70637f8d54b44824827fd3a14ef56cc9ca2c0e74ac2b770a4c9e87  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.15.0/Colophon-0.15.0-arm64.dmg).

## Not done, named rather than implied

- **Nothing in this release has been driven in the built app.** Verification here is signing,
  hashes, transport and startup — it says the artifact is sound, not that the walk works.
  The walk is the largest new surface Colophon has shipped in a release, and the shape that hid
  five defects during the slice was a **nested list**; a record containing one is the fixture that
  exercises it.
- **Two changes from 0.14.0 remain unconfirmed in the real app** and are still unconfirmed here:
  pressing Choose on a live question card, and typing in a nested bullet to see whether the
  flicker is gone. The nested-list check above settles the second one in the same sitting.
- Install from the public DMG on a second Mac, and a native update-and-restart from 0.14.0 to
  0.15.0. The update path's signature verification is proven against the downloaded archive; the
  native restart is not.
- An unnotarized first build of this version exists locally at
  `target/release/bundle/dmg/Colophon-0.15.0-arm64.BHbRNr/` (DMG `b03cd936…`), made before the
  signing variables were set. It is **not** the published artifact and should be deleted.
