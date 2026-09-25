# The suite stopped running and started hanging — board row 178

**Date:** 2026-09-25 · **Branch:** `cc/suite-tmpdir` off `main` at `74a8a39a`
**Commits:** `76bdee28` (layer 2), `642db735` (layer 1)

## If you are here because a test went red

The gate is **`every bare mkdtempSync caller is on the allowlist, exactly`**, in
`tools/zettel-cli/test/tmp-dir-gate.test.ts`. It fails when a file calls
`mkdtempSync(join(tmpdir(), …))` and is not named in `scripts/tmp-dir-allowlist.json`.

**The remedy is `scripts/test-tmp-dir.ts`** — `tmpDirFor(t, prefix)` when your test has its
context, `tmpDirMaker(after)` when a file makes temp directories inline under several prefixes, or
`tmpDirFactory(after, prefix)` when a file has one fixture prefix and you want its call sites left
alone. Migrate the file, then **delete its line from the allowlist in the same commit** — the gate
fails in that direction too, so a file that no longer calls `mkdtempSync` may not stay on the list.

If you are deliberately adding a bare caller, add the file to the allowlist and say why in the
commit. The suite's own temp home comes from `scripts/with-fresh-tmpdir.mjs`; you do not need to
touch it.

## What happened

The CLI suite was cited as "slow": 260s on `main`, past 600s in a worktree. It was not slow. It
was **hung** — `seat-doors.test.ts` sat for 20m46s at **0.01s of CPU**, parked in `kevent`, holding
only pipes. Nothing was computing.

`mkdtempSync(join(tmpdir(), …))` was groping the machine's temp directory — **73,508 entries,
2.1 GB** — for a free name.

## The histogram, because the first two prefixes were the wrong subject

The two families found first (`zettel-doors` 1,760 and `zettel-fixture` 298) accounted for about
2,000 of 73,508. Grouping **all** of them changed the sentence:

| | |
|---|---|
| TMPDIR entries | **73,508** (2.1 GB) |
| Distinct prefix families | 1,279 |
| Temp prefixes appearing in our own sources | 266 |
| **Entries matching a prefix our sources pass to `mkdtempSync`** | **38,911 (52.9%)** |
| Still ours under constructions the grep missed | `suggest-answer` 1,100 · `tools-suggest-marker` 736 · `suggest-answer-keys` 540 · `relay-route-root` 315 |
| Clearly foreign | `.com.openai.codex` 511 · `BlobRegistryFiles` 179 |
| **Leaked by ONE full run** | **1,242** |

So `seat-doors` was rank 4, behind `zettel-char` at 2,755. This was never one bad file: **every
fixture makes a temp directory and none removes it**, and 73,508 is roughly sixty runs of that.

Written from the histogram rather than from the two prefixes found first. Had it been written from
those, the row would have said "add cleanup to `seat-doors`" and fixed about 3% of it.

## Layer 2 — the suite owns its temp (`76bdee28`)

`scripts/with-fresh-tmpdir.mjs` makes a temp directory at start and removes it at exit — on
failure and on **SIGINT/SIGTERM/SIGHUP** as well as success — and puts `TMPDIR`, `TMP` and `TEMP`
into the child environment, so the butler and the CLI under test write there too rather than into
the machine's.

| | before | after |
|---|---|---|
| Directories a run leaks into the **machine's** temp | **1,242** | **0** |
| Machine TMPDIR across a full run | 72,696 → 72,696 | delta **0** |
| Suite | 1743 pass / 1 fail / 260s | 1743 pass / 1 fail / **239s** |

Verified individually: child sees a fresh TMPDIR (0 entries); exit code 7 comes back as 7; three
leaked directories reported and removed; SIGINT cleans and reports.

**The 21 seconds are `mkdtemp` no longer walking 72,000 entries — not a change to any test.** No
test was touched by this commit.

## Layer 1 — a helper, and a ratchet for the rest (`642db735`)

A ban would have meant migrating 166 files in one pass. Instead
`scripts/tmp-dir-allowlist.json` names the files still calling `mkdtempSync` bare: on the list is
allowed, off the list fails and is told `tmpDirFor` by name, and a migrated file leaves the list in
the same commit. **The list is asserted exactly, never by count** — a count lets someone add one
caller and remove another and stay green. The gate checks both directions.

**Three signatures, one implementation.** `tmpDirFor(t, prefix)`, `tmpDirMaker(after)` and
`tmpDirFactory(after, prefix)` (which is `tmpDirMaker` with the prefix bound) all route through one
`makeDir` and one `removeDir`, so a future retry on EBUSY lands once. The first draft had three
implementations; that was caught in review and folded before this receipt.

| | before | after |
|---|---|---|
| Files calling `mkdtempSync` bare | **166** | **161** |
| Leaked entries inside the run's own temp | 1,242 | **1,136** |

Five migrated, chosen by directories on disk — `zettel-char` 2,755, `one-record` 2,018,
`runners-cfg` 1,852, `zettel-doors` 1,760 — except `agent-supervisor`, chosen for its 20 call
sites, the most of any single file. One line per call site, **no test signature changes**.

The 106-per-run reduction is ~8.5% of the leak, against the ~11% of on-disk directories those five
accounted for. Consistent, and worth stating so the modest number is not read as the migration
having failed.

**The remaining 161 are not owed by this branch.** The gate owns them, one file at a time, whenever
each is next touched.

## Verification

- `typecheck-all: clean`
- Butler suite: **283 pass, 0 fail**
- Full CLI suite: **1745 pass, 1 fail, 243.5s** — the +2 over `main`'s 1743 are this gate's own
  tests; the 1 failure is `char-answer`'s merge-base golden, which fails on `main` identically
- Gate proved red before migration (naming the five and the remedy), red again when a bare caller
  is added to a migrated file, green when removed

## Ruled out while here

- **None of `main`'s twelve standing vitest failures touches a temp directory**, so none is
  temp-shaped.
- **`char-answer`'s golden fails on a fresh temp exactly as on a full one** — a real standing
  failure, not a temp artifact. That candidate for "a failure nobody can reproduce on purpose" is
  closed, negative.

## Not done, and what it would take

- **`test:e2e` is not wrapped.** It is a real candidate: three e2e files use `tmpdir`, and the
  recorded "all scenes stuck at Loading…" hang has this cause. The wrapper is generic and would
  apply unchanged. Verifying it is **one run of `test:e2e` under the wrapper from the PRIMARY
  checkout** — a worktree cannot do it, because `pnpm`'s dep-status check refuses a mirrored
  `node_modules` and takes the `webServer` chain down at step one. A fifteen-minute job for whoever
  is next in the primary checkout.
- **The 2.1 GB is not reclaimed.** 47% of those entries were not written by us, so deleting them is
  the owner's call, not this branch's.

## The pattern, not just the instance

The comparator unification earlier the same day found the canonical replay order written four
times, every copy private. This found `fromCounter` re-implemented three times **beside an exported
`rangeStart` doing exactly that**, and `mkdtempSync` called bare in 166 files beside no helper at
all. The shape is the same each time: **a private re-implementation of something the package
already exports, or should.** It is invisible per file and expensive in aggregate, and neither a
review nor a type checker sees it — only counting does.
