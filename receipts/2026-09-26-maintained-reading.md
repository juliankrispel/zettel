# Task 0 — the fold census

**Branch:** `cc/maintained-reading` · measurement only, no production code touched.

**Fix round 1:** raised sample size 5 → 11 per path (odd, so the median is a real sample, not an
average of two) after two rows' medians were close enough that run-to-run noise could have
inverted their true ordering at n=5; added `min_ms`/`max_ms` alongside the median so the table
below states the observed spread instead of implying precision the sample doesn't support; added a
measured `classifyRecord(txns).kind` / `.regime` check per record instead of asserting "sealed"
with no shown mechanism.

## Method

A throwaway probe (never committed — it lived in the session scratchpad, run with
`node --import tsx`, `NODE_PATH` pointed at this worktree's `node_modules` so `@zettel/*`
resolved) registered the comment and figure islands exactly as
`tools/zettel-cli/src/index.ts:84-85` does, then called `classifyCountForTests()` from
`@zettel/collaboration` before and after each path to count folds, and timed each call with
`performance.now()` — 3 warm-up calls discarded, then 11 measured calls, reporting the median plus
the min/max of that sample. Every measured call for a given path produced the same fold count (no
variance in the fold count itself — only in timing), so one number labels each row's fold count.

Four paths were census'd:

1. `openRecord(dir, opts)` — `tools/zettel-cli/src/open-record.ts`.
2. `viewsOf(dir, keysRoot, warn)` — `tools/zettel-cli/src/epoch-keys.ts`.
3. `metadataOf`'s body — `tools/zettel-cli/src/serve-verb.ts:914-923`. A closure, so its body
   (`landedStateOf` + `readDir` + `classifyRecord` + `recordIdOf`) was reproduced inline, uncached
   — i.e. what runs on a cache miss.
4. The dispatch block — `tools/zettel-cli/src/serve-verb.ts:634-651`. Also a closure; its three
   calls (`classifyRecord(txns)` at line 640, `openRecord` at 645, `viewsOf` at 646) were
   reproduced inline, `binding` fixed at `null` (no sync binding in the probe, so `recordIdOf` — the
   `binding?.recordId ?? recordIdOf(txns)` fallback — runs as it does for any unsigned or
   unbound record).

## Records measured

Both read-only, per instruction; neither was written to. `kind`/`regime` are measured values —
one call to `classifyRecord(txns)` per record, printed, not assumed:

| record | txns | digest | `classifyRecord(txns).kind` | `.regime` |
|---|---|---|---|---|
| `Guru Board.zettel` | 2955 | `sha256:ce7213f214b61d2d…` | `signed` | `sealed` |
| `Colophon Roadmap.zettel` | 2145 | `sha256:1c6f49a3a11fe3fa…` | `signed` | `sealed` |

`classifyRecord-alone` — one bare `classifyRecord(txns)` after `readDir`, not one of the four
census rows below, but the per-fold price the rest of this table is denominated in — costs a
median 363ms (observed range 355–372ms, n=11) on Guru Board and a median 212ms (range 209–214ms,
n=11) on Colophon Roadmap.

## Census

All times are the median of 11 warmed-up calls, rounded to the nearest millisecond; the bracketed
range is [min, max] over those 11 calls, so a cell's true value should be read as "around this
number, not more precisely than the range shown" rather than as an exact figure.

| path | folds today | folds necessary | ms (Guru Board) | ms (Colophon Roadmap) |
|---|---|---|---|---|
| `openRecord` | 1 | 1 | 568 [558–630] | 253 [251–261] |
| `viewsOf` | 1 | 1 | 428 [422–445] | 239 [235–246] |
| `metadataOf` body (uncached) | 1 | 1 | 369 [359–372] | 215 [213–226] |
| dispatch block (`serve-verb.ts:634-651`) | **3** | 1 | **1382 [1360–1404]** | **711 [703–731]** |

For reference, `classifyRecord-alone` (not a census row): 363 [355–372] ms (Guru Board), 212
[209–214] ms (Colophon Roadmap). Note that on Colophon Roadmap this baseline's range (209–214)
overlaps `metadataOf` body's range (213–226) — `metadataOf`'s body does strictly more work
(`readDir` + `classifyRecord` + `recordIdOf` + `landedStateOf`, vs. `classifyRecord-alone`'s
`readDir` + `classifyRecord`), so its true cost is higher, but the two are close enough on this
smaller record that the difference sits inside measurement noise at this sample size; the median
ordering (369 > 363 on Guru Board, 215 > 212 on Colophon Roadmap) is consistent with that expectation
in both cases, but should not be read as more than "consistent with, at this precision."

Folds-today counted live via `classifyCountForTests()`; ms is measured wall time, not a claim of
CPU-only cost.

## Findings

- **`openRecord` folds once.** Matches the gate installed in 0.176.1 (`open-record.ts:154`'s single
  `cls` threaded through `disagreement`, `full`, and the tail-apply path). Not a defect.
- **`viewsOf` folds once.** Its one `classifyRecord(txns)` call (`epoch-keys.ts:301`) is the only
  fold on its path; `ringOver`/`epochsOf` do not re-fold. Not a defect.
- **`metadataOf`'s body folds once** per cache miss (`readDir` then `classifyRecord`,
  `serve-verb.ts:918-919`). The surrounding `Map` cache keyed on `landedStateOf(dir)` means a
  *warm* call folds zero times; this row measures the miss path only, as the brief asked. Not a
  defect on its own terms — the defect, if there is one, is that this fold and the dispatch
  block's and `openRecord`'s are three unrelated folds of the same bytes, addressed by task 1+,
  not by this task.
- **The dispatch block folds three times, and that is a defect, not a caching opportunity.**
  `serve-verb.ts:640` calls `classifyRecord(txns)` directly, immediately followed by `openRecord`
  (line 645, 1 internal fold) and `viewsOf` (line 646, 1 internal fold) over the *same* `txns` read
  moments earlier by the *same* `readDir(dir)` call at line 637 — three independent verifications
  of one signature chain, back to back, inside a single dispatch. On Guru Board that is roughly
  1089ms (3 × the 363ms `classifyRecord-alone` baseline) of the row's ~1382ms median total — about
  79% of the wall time; on Colophon Roadmap it is roughly 636ms (3 × 212ms) of ~711ms — about 89%.
  The fix is not a cache — `openRecord` and `viewsOf` already each fold internally and correctly
  once — it is that this call site has no reason to compute `cls` a third time when it is about to
  call two functions that each compute it for free; later tasks that thread one classification
  through all three should collapse this row to 1 fold.

## What this does not settle

This task counted and timed; it did not change a call site. Whether the fix is a shared
classification threaded through the dispatch block, a per-open cache, or something else is for the
tasks after this one — this receipt is the number they measure against.
