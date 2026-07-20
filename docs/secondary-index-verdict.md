# Secondary-Index Incrementalization — Verdict

- **Status:** Written for human sign-off (Julian). The milestone's CORE (idIndex → persistent HAMT) is
  complete, reviewed, and correctness-proven; the project-phase residual is measured and scoped as the
  clear next work. Nothing merged — all on branch `secondary-index-incremental`.
- **Date:** 2026-07-20
- **Basis:** [ADR 010](decisions/010-secondary-index-incrementalization.md) + the
  [end-to-end locality verdict](e2e-locality-verdict.md) it was scoped from. Numbers from `store-bench`,
  the end-to-end `projection-bench`, and focused retention/`offsetOf` probes.

## Overall — the core goals are MET; a real regression + a remaining project-phase miss are named

The milestone set out to make the sum-tree's `idIndex` incremental + structurally shared. **It did, and
the two headline metrics both landed:**

| metric | before (e2e verdict) | now | |
|---|---|---|---|
| **edit phase** p50 @1M | ~400 ms (rebuild-first) | **0.32 ms** | the HAMT does its job |
| edit phase p50 @100k | 13.6 ms | **0.57 ms** | ~24× |
| **cheap history / version** @100k | 7.07 MiB | **206 KiB** | **~34×** — history is now cheap |
| correctness | (gates) | **PASS + id-space proof** | see §4 |

But the honest full picture has two named costs:

1. **A genuine `offsetOf` regression** (measured): the HAMT's O(log n) `get` replaced the flat Map's
   O(1). `offsetOf` on `sumTree`: **165 → 380 ns @100k (2.3×), 260 ns → 1.22 µs @1M (4.7×)**. This is
   the inherent price of a shareable id-map, and it feeds the project phase.
2. **The project phase is now the dominant miss** — end-to-end p50 4.5 ms @100k / 61 ms @1M
   (bar < 2 / < 8 ms). The store is fixed; the projector is unchanged and its 1M project p50 rose
   29 → 57 ms, almost certainly the `offsetOf` regression amplified by the mark index's heavy
   `offsetOf` use, plus the pre-existing projector residuals. **Sub-phase attribution is the next work**
   (it needs projector instrumentation and was not rushed at the end of this pass).

## 1. The HAMT (Piece A) + incremental idIndex — the core win

`idIndex` is a hand-rolled 32-way persistent HAMT (`id-hamt.ts`), updated incrementally per edit (only
the changed leaves' atoms `.set`, the rest shared by structure). Opus-reviewed: `changedLeaves` is
provably the exact set of changed leaf objects; no shared-node mutation; structural sharing proven by
reference-equality. This is what drops both the edit-phase rebuild (O(atoms) → O(edit)) and per-version
retention (O(atoms)/version → a shared delta).

## 2. Cheap history — solved (34×), and route-B is DE-earned

Retention fell **7.07 MiB → 206 KiB/version @100k**. A lean-array conversion of `leafStart`/
`leafFullStart` (Map → number[]) shaved a further 245 → 206 KiB. Crucially, **that measured only ~40 KiB
of savings** — disproving the pre-guess that the flat `leaf→offset` maps dominate retention. The
remaining 206 KiB/version is the `leafIndex` Map + leaves array + per-edit tree/HAMT path-copy nodes.
**Consequence: full route-B (store routes in the HAMT to eliminate the leaf-maps) would save only ~40 KiB
— not worth its route-maintenance-under-restructure complexity. Route-B is deferred/dropped**, replaced
by the cheap lean-array win. (At 1M the per-version cost scales to ~2 MiB; the ≤1 MiB/version bar is the
one number not yet met, but the 34× improvement makes history practically cheap and unblocks the undo
slice.)

## 3. `applySplice` / edit phase — fixed, bimodal

`sumTree.applySplice` (single-char insert) is now **0.49 ms @100k, 4.09 ms @1M** (was O(n) rebuild-first,
183 ms @1M for arrayStore-scale). The 1M splice cost is the flat `leaf→offset`/`leafIndex` rebuild
(O(leaves)) + incremental HAMT; mark ops are ~0.3 ms (no store rebuild). So the edit phase is bimodal
(mark ops fast, splices ~4 ms @1M) — well under budget, dominated now by the O(leaves) index rebuild.

## 4. Correctness — PASS, id-space gate proven non-blind

- Oracles retained (`arrayStore`, `project`, `attributesAt`), signatures unchanged.
- The **immutability property was extended to id-space** (`offsetOf`/`isDeleted` on retained versions —
  live/tombstoned/cross-agent ids), because `project`/`materialize` never read `idIndex`. **Proven
  non-blind end-to-end:** temporarily breaking the real HAMT to mutate a shared node in place flips the
  property RED (`expected 1 to be +0` — a retained version's `offsetOf` changed). So the cheap-history
  sharing is *proven* non-corrupting, not just asserted.
- The broken-in-place HAMT non-vacuity proof + the differential harness (bit-identical to `arrayStore`)
  gate every change. Full suite green; typecheck clean.

## 5. Conclusion — what's done, what's next

**Done & reviewed:** the persistent-HAMT `idIndex` (the milestone's core) — edit phase fixed, cheap
history 34× and proven non-corrupting. `arrayStore` untouched; no classes; no deps.

**Named, not yet fixed:**
- **The `offsetOf` regression (4.7× @1M)** — inherent to the shareable id-map; the lever is to reduce
  `offsetOf` *calls* in the projector, not to un-share the index.
- **The project phase (57 ms @1M)** — the dominant remaining latency miss. **Next work: attribute it by
  sub-phase** (`offsetOf`-in-mark-resolution vs mark-index insert memmove [Piece C] vs O(chunks)
  dirty-detect [Piece D] vs the incremental-forest valve on `turnInto`), each with a number, *then* fix
  the biggest — the profile-first discipline, not rushed at the tail of this pass.
- **Bulk/transient HAMT builder** — the fresh build (`idMapFromEntries`, one `.set`/atom) is ~25× slower
  than the native Map; hits the initial doc load + the rebuild-first fallback (not the per-keystroke
  path). ~20 lines; cleanup backlog (pays twice: M3 large-doc open + bench iteration).

A documented result with every cost measured and named is the deliverable. The store-side goal —
incremental, shared `idIndex` — is achieved; the projector's `offsetOf`-driven project phase is the
next, well-scoped target.
