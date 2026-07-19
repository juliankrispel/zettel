# 003 — Correction order: orphaned → cycle → invalid-nesting, all resolve to root-promotion

- **Status:** Accepted
- **Date:** 2026-07-19
- **Relates to:** Slice 4 (corrections), `packages/projection/src/corrections.ts`, `packages/projection/src/repairs.ts`.

## Context

Concurrent editing can leave a block marker's `parent` mark pointing at something that
isn't a valid container for it, or missing altogether. `resolveParent` (in
`corrections.ts`) walks each block's declared parent and decides whether to honor it or
fall back to root. There are three distinct ways a declared parent can be unusable:

1. **Orphaned parent** — the referenced marker id doesn't exist in the document at all
   (e.g. it was deleted concurrently, or never existed on this replica).
2. **Cycle** — the parent chain, followed upward, revisits the block itself (e.g. two
   concurrent `indent`s each pointing at the other's block).
3. **Invalid nesting** — the parent exists and isn't part of a cycle, but its
   `blockType` cannot contain the child's `blockType` per `CONTAINMENT` (e.g. a
   `list-item` marked as the parent of another `list-item`, or a `paragraph` claimed as
   a parent).

`resolveParent` checks these in that fixed order — orphaned, then cycle, then invalid
nesting — and any of the three failures produces the same outcome: `undefined`, meaning
"promote to root."

## Decision

**Correction order is orphaned → cycle → invalid-nesting, and all three collapse to the
same repair: promote the block to root.** We do not attempt "best effort" reparenting
(e.g. walking up the broken chain to find the nearest valid ancestor) — root is always
the fallback target, because:

- Root-promotion is the deterministic, *total* fallback: `resolveParent` never
  containment-checks the root itself, so promoting a block whose type root doesn't
  formally list (e.g. a `list-item` orphaned by a concurrent delete) is possible and
  intentional, not an oversight. The promoted block ends up rendered flat at the top
  level rather than nested — which is fine, because *validity is interpretation*: a
  weird or unexpected configuration should render sensibly, never be rejected. Root is
  simply the one place `resolveParent` always terminates, guaranteeing every repair
  converges in a single pass.
- It keeps the repair mechanically simple and idempotent: re-running `resolveParent`
  after a root-promotion always returns the same root parent, so corrections converge
  in one pass — there is no need to re-check further up a repaired chain.
- The three failure modes are mutually exclusive by construction (checked in sequence,
  each an `if` that returns before falling through), so there's no ambiguity about
  which "reason" a given block reports.

`corrections(doc)` (in `repairs.ts`) reuses this exact order to classify *why* a block
needed a repair, and surfaces one `Repair` per mis-parented block: `{ reason, markerId,
tx }`, where `tx` is an `indent(doc, markerId, corrected ?? "root", ...)` transaction
tagged with `origin: "$repair"`. These are **undoable, ordinary transactions** — the
caller decides whether/when to `apply` them. `corrections` never mutates the document
and never calls `apply` itself.

## Consequences

- **`project` stays pure.** `project(doc)` already applies the same `resolveParent`
  logic internally (in `project.ts`) so a doc always renders sensibly even before any
  repair transaction is applied — corrections are a *convenience surfaced to the user
  or an editing agent*, not a precondition for projection to work.
- **Applying a repair is idempotent w.r.t. `corrections`.** After `apply(doc,
  repair.tx)`, `corrections(repaired)` no longer reports that block, because its
  `parent` mark now matches what `resolveParent` would have picked (verified directly
  in `repairs.test.ts`).
- If a future containment rule set allows a block type to nest under multiple valid
  ancestors, root-promotion remains the correct default; picking a "better" ancestor
  would require additional product-level policy (e.g. "was there an intended sibling?")
  that is out of scope for this mechanical repair pass.
- Repair `tx`s are ordinary `Transaction`s (same shape as user edits): they can be
  composed, rebased, and undone through the standard transaction machinery. They use a
  dedicated `$repair` agent/origin so they're identifiable in history if needed.
