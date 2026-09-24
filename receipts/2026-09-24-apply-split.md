# Task 3½ — split validation from application

**Branch:** `cc/apply-split` · **Not merged.** Landing is Julian's word.

## What changed

`replayRecord` is now the composition `classifyRecord(log) → applyFrom(...)`. `applyFrom` applies
only the transactions it is handed, under a classification computed over the whole log, so
**validation sees every transaction and application sees a subset**.

- `packages/collaboration/src/doc-dir.ts` — `loadDoc` takes an OPTIONAL pre-computed
  classification, defaulting to `classifyRecord(txns)`. Every existing caller is unchanged.
- `tools/zettel-cli/src/read-record.ts` — `applyFrom` extracted; `replayRecord` reimplemented as
  its composition. The key ring is folded from the whole log, not from what is applied: epoch
  mints and grants sit anywhere in a history.
- `tools/zettel-cli/test/read-record.test.ts` — a second structural gate.
- `tools/zettel-cli/test/signed-fixtures.ts` + its tests — Task 0.
- `tools/zettel-cli/test/apply-split.test.ts` — the equivalence property.

## Why it exists

Before the split, `loadDoc` classified whatever it was handed. A tail-only replay therefore
classified the **tail**, found no founding self-grant, and withheld everything — six real records
replayed to the wrong document (`dfc117a3`).

## Checks

| check | branch | main |
|---|---|---|
| `scripts/typecheck-all.mjs` | **clean, 0 errors** | clean, 0 errors |
| `tools/zettel-cli` suite | 1728 pass / 1 fail | 1717 pass / 1 fail |
| failing test NAMES | **identical to main** | — |
| `packages/collaboration` (vitest) | 48 files / 335 pass / 0 fail | — |

The single shared failure is pre-existing and unrelated:
`S2-G1/G2/G3 answer/refuse-builder-kind replays byte-identical to the merge-base golden`.
The +11 passes are this branch's own new tests.

## The gate, proven rather than assumed

`applyFrom` takes a classification on trust, so it is allow-listed by file
(`read-record.ts`, `open-record.ts`) with a positive arm that cannot pass by finding nothing.
**Proved it fires:** planting `const _probe = () => applyFrom;` in `links-verb.ts` turns it red with
*"applyFrom takes a classification on trust; add the file to APPLY_FROM_CALLERS deliberately, or use
readRecord"*. Restored, green again.

## What this does NOT settle

The snapshot **base format** question is open and upstream of Tasks 4–6. Applying a tail onto
`serialize()` output produces a different — and on `meki` a **larger** — document. Nothing in that
question touches this branch: the split, the gate and the fixtures stand on their own.
