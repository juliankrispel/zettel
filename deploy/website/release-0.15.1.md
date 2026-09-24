# Colophon 0.15.1

Published on 2026-09-24 from `b55fbf31`, with CLI `0.174.1`. `main` was **not** pushed before
publication (no push was requested for this release). 9 commits since 0.15.0's build point, on the
same day.

## Release notes

- Typing in a record you have been keeping for a while is quick again. Every keystroke was re-reading the record's whole history to work out who wrote what, so the longer a record had been going, the slower it got to type in — on a busy board, about half a second per character.

The staged manifest's `notes` are byte-identical to the changelog entry. Copy checked against the
changelog guard **by hand, without Jev** — the `typesafe-ai` skill was not available in the session
that prepared this, as for 0.12.1 through 0.15.0.

## One fix, and how it was found

`createAttributionIndexCache` (`tools/newsprint/web/attribution.ts`) memoized on `files.length` —
**a value that changes on every keystroke**, because a keystroke appends a transaction. So every
character re-parsed every transaction in the record and rebuilt the attribution index by walking
every counter of every claim: **O(entire history) per keystroke**, invisible on a young record and
worse every day on an old one. Introduced 2026-08-03 (`ce0c32eb`); **not** a 0.15.0 regression,
checked because 0.15.0 had shipped hours earlier and touched the same file (it added
`formatObservedTime`, which never runs on this path).

Transactions are append-only, so the previous answer is never wrong, only short. The cache now
parses and folds **only the new tail** when the file list has grown and its prefix is intact; a
shrunk list or a changed prefix still takes the full rebuild.

**The diagnosis came from the owner's own Chrome Performance recording of the real board**, after
three agent hypotheses had been measured and discarded — `attributesAt` in `decorateQuestion`
(0.3% of the frame), the container reference-skip (real, but self-heals after one keystroke), and
nesting depth (sub-millisecond). Each was a genuine finding; none was the bug. The profile settled
it in one recording:

| activity | self | total |
|---|---:|---:|
| `buildAttributionIndex` | 139.3ms (59.4%) | 142.0ms |
| `parseAnyTxn` | 39.0ms (16.6%) | 40.6ms |
| anonymous, `attribution.ts:84` | 12.5ms | **181.0ms (77.2%)** |
| `attributesAt` | 0.7ms | 1.6ms (0.3%) |

One keystroke was a **459ms** frame on a board with about 2,000 transactions and counters to
~43,800. The lesson recorded rather than left implied: the layer an agent can cheaply measure
(jsdom microbenchmarks) was not the layer the cost was in, and a real profile should have been
asked for first.

Also in this release, not user-visible: `decorateQuestion` no longer pays a record-wide
`offsetOf`/`attributesAt` for every list-item that owns a sub-list. It repairs
`question-card.perf.test.ts` ("rendering N blocks does not consult the doc per block"), which was
**red on main** before this.

## Relay

Not updated. Nothing relay-facing changed since 0.12.0.

## Verification

- `dist-build.sh` (run by Julian): Developer ID signing, notarization, stapling and Gatekeeper
  assessment passed for app and DMG. The bundled sidecar reports `zettel 0.174.1 (b55fbf31)`.
- **Two builds were started concurrently** and shared `target/release/bundle`. The first died at
  `xcrun stapler validate` while the second mutated the same bundle; the second exited 0. The
  surviving artifact was therefore checked against **its own per-file manifest**
  (`Colophon.app.sha256`): **56 of 56 files match**, so nothing altered the bundle after the build
  measured it, and it is notarized and stapled as that exact tree. A concurrent second
  `dist-build.sh` will reliably kill one of the two.
- The updater archive verified against the shipped public key in-build and **again after
  download** — the fetched `Colophon.app.tar.gz` installs a host printing
  `zettel 0.174.1 (b55fbf31)`.
- Uploaded to `releases/.incoming-0.15.1/` and renamed into `releases/0.15.1/` only after the three
  remote SHA-256 sums matched the local ones; the move refused to run if `0.15.1` already existed.
- **Checked from outside the server**: all three files fetched over HTTPS matched their local
  SHA-256 exactly. The app inside the downloaded DMG reports 0.15.1 and is accepted by Gatekeeper
  as `source=Notarized Developer ID`, origin `Developer ID Application: Julian Krispel
  (G6WUW3HS3H)`.
- `index.html` and `mark.svg` unchanged, not re-uploaded.
- Feed switch (run by Julian): locked atomic rename, 0.15.0 → 0.15.1. The previous feed is saved at
  `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.15.1.json` and still reads
  0.15.0. The live manifest is **byte-identical** to the staged one, served `Cache-Control:
  no-store`. 0.14.0 and 0.15.0 downloads remain reachable for rollback.
- Before the build: `node scripts/typecheck-all.mjs` → `typecheck-all: clean` on merged main.
  Test suites compared to main **by failing test NAME**: 9 failures on both, all pre-existing,
  **none new**; one test red on main now passes.

## Signed artifacts

```text
0cdb060572b043ffc9ced2b9ecc593ec6ce14879bb6c099681e7b89cad035e5d  Colophon-0.15.1-arm64.dmg
845f83c310ea82432630c999457b9fad8bbaa887a17d41f73caeb5ddfde7a739  Colophon.app.tar.gz
1f314b9b3e1766095acd5caf637616bd2798cbc120e72dcf0af0d87516189d76  Colophon.app.tar.gz.sig
cc158535597615905b3fedf41ff7331b5749b38b58d3c52e2dbf726accd99e95  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.15.1/Colophon-0.15.1-arm64.dmg).

## Not done, named rather than implied

- **The fix has not been confirmed on the real board.** It is proven by four gates — an appended
  transaction costs one parse (counted through a `json` getter, so the cost is measured rather than
  inferred), the incremental index is identical to a whole-history rebuild, a changed prefix
  rebuilds instead of folding onto the wrong record, and the existing test that asserted a rebuild
  per append now asserts one build. None of that is the owner's fingers on the real record. **The
  check that counts is re-running the same Performance recording on the Guru Board and finding
  `buildAttributionIndex` gone from the profile.**
- **The container reference-skip gap is real and unfixed.** A block inside a container loses the
  O(dirty) fast path because `nodeMap` is never populated for children rendered inside a fresh
  `renderBlock` — one entry for 200 children — so the first keystroke after mount rebuilds every
  block in the document (201 of 201 in a list, against 1 of 200 root-level paragraphs). It
  self-heals on the second keystroke, so it is a mount cost, not a typing cost. It deserves a gate
  beside Gate 1; Gate 1's corpus is root-level paragraphs and cannot see it.
- **The post-restart CPU storm is uncharacterised.** A freshly restarted host burns roughly a full
  core for tens of minutes indexing 37 records (one with ~2,000 transactions), settling to ~4%.
  Separately, the desktop tray opens one SSE stream per record and re-polls `/.shelf/state` 250ms
  after any event on any record, so typing in one record triggers whole-library sweeps — a
  pre-existing amplifier from `948b918a`, not from any release this day.
- **Record compaction remains blocked**, which is why a 119-byte `base.json` is replayed from ~2,000
  transactions on every open. `cc/snapshot-core` @ `dfc117a3` is green on an unsigned fixture and
  wrong on 6 of 6 signed records: a snapshot base carries no signature-chain material, so a
  tail-only replay withholds every transaction. Needs a design answer before more code.
- Install from the public DMG on a second Mac, and a native update-and-restart, are still not done.
- 0.15.0's two unconfirmed changes remain unconfirmed: pressing Choose on a live question card, and
  typing in a nested bullet to see whether the flicker is gone.
