# Task 0 — the fold census

**Branch:** `cc/maintained-reading` · measurement only, no production code touched.

## Method

A throwaway probe (never committed — it lived in the session scratchpad, run with
`node --import tsx`, `NODE_PATH` pointed at this worktree's `node_modules` so `@zettel/*`
resolved) registered the comment and figure islands exactly as
`tools/zettel-cli/src/index.ts:84-85` does, then called `classifyCountForTests()` from
`@zettel/collaboration` before and after each path to count folds, and timed each call with
`performance.now()` — 2 warm-up calls discarded, then 5 measured calls, reporting the median. Every
measured call for a given path produced the same fold count (no variance), so one number labels
each row.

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

Both read-only, per instruction; neither was written to.

| record | txns | digest |
|---|---|---|
| `Guru Board.zettel` | 2955 | `sha256:ce7213f214b61d2d…` |
| `Colophon Roadmap.zettel` | 2145 | `sha256:1c6f49a3a11fe3fa…` |

(`classifyRecord-alone` — one bare `classifyRecord(txns)` after `readDir`, not one of the four
census rows — costs 357.80ms median on Guru Board and 221.52ms on Colophon Roadmap. That is the
per-fold price the rest of this table is denominated in.)

## Census

| path | folds today | folds necessary | ms (Guru Board) | ms (Colophon Roadmap) |
|---|---|---|---|---|
| `openRecord` | 1 | 1 | 576.99 | 267.84 |
| `viewsOf` | 1 | 1 | 426.31 | 235.85 |
| `metadataOf` body (uncached) | 1 | 1 | 366.42 | 214.51 |
| dispatch block (`serve-verb.ts:634-651`) | **3** | 1 | **1354.24** | **709.95** |

Folds-today counted live via `classifyCountForTests()`; ms is the median of 5 warmed-up calls.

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
  of one signature chain, back to back, inside a single dispatch. On Guru Board that is
  ~1073ms of the row's 1354ms total (three folds at ~358ms each is 79% of the wall time); on
  Colophon Roadmap it is ~665ms of 710ms (94%). The fix is not a cache — `openRecord` and `viewsOf`
  already each fold internally and correctly once — it is that this call site has no reason to
  compute `cls` a third time when it is about to call two functions that each compute it for free;
  later tasks that thread one classification through all three should collapse this row to 1 fold.

## What this does not settle

This task counted and timed; it did not change a call site. Whether the fix is a shared
classification threaded through the dispatch block, a per-open cache, or something else is for the
tasks after this one — this receipt is the number they measure against.
