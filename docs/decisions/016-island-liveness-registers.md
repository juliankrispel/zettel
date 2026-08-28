# 016 — Island liveness registers & the prop taxonomy rule

- **Status:** Accepted — the convergence + invertibility contract for mutable island props. Introduced by
  the island-op undo-barrier lift; governs `@zettel/island-table`'s axes/merges and `@zettel/island-comment`'s
  `resolved`, and every future userland island.
- **Date:** 2026-07-24
- **Relates to:** [ADR 012](012-undo-barriers-and-delivery-order.md) (higher-op-id-wins LWW — the tie-break
  this applies to island props; 012 carries a forward pointer here), [ADR 006](006-tombstones-cross-agent-convergence.md)
  (tombstones as part of the value), [ADR 015](015-doc-serialization-format.md) (props stay JSON-plain — the
  register shapes included), the atom `livenessId` revive slice (the precedent), and the
  [island freeze/extract verdict](../island-freeze-extract-verdict.md) (islands extend in userland).

## Context

Island structural changes must be **convergent** (concurrent edits from many agents reach the same state
regardless of delivery order) and, now, **invertible** (undo restores the prior state). Table row/col/merge
*removal* originally appended an id to a monotonic tombstone list (`deletedRows`/`deletedCols`/
`deletedMerges`, "never pruned"). That converges — but it **cannot be undone**: un-appending a monotonic
list isn't a convergent operation, so the undo engine treated every `island` op as a barrier.

This is the exact fork the atom layer already crossed. Runs were once delete-only; the revive slice
introduced per-atom LWW `livenessId` registers **because undo demanded symmetry**, and the
`delete → undo → delete` counterexample is what killed the softer variants then. The axes and merges have
arrived at the same fork for the same reason. The answer is the same: **one liveness story everywhere.**

## Decision

### The liveness register model
A mutable island fact whose value can change (including being un-set) is stored as a **per-key LWW
register**: each key maps to the winning writer's `{ value, livenessId }`, resolved by
`pidCompare(livenessId)` (ADR 012). Concurrent writers converge on the highest-id write, in any order.

- **Table axes/merges:** `deletedRows`/`deletedCols`/`deletedMerges` become per-id registers of
  `{ deleted, livenessId }`. `rowIds`/`colIds`/`merges` stay grow-only ordered sets (their *membership*
  only grows; their *liveness* is the register). Default (id present, no register entry) = **alive**.
- **`livenessId` is REQUIRED on remove construction.** `removeRow`/`removeColumn`/`unmergeCells` take a
  `livenessId`; an id-less remove is a construction error. **Why:** the ported counterexample —
  `removeRow → undo → removeRow` must converge on every replica in both delivery orders. Without a
  required, dominating id on each write, the undo (a revive) and a concurrent re-remove cannot be ordered,
  and replicas diverge. This is the run slice's option (a), for the same reason it was chosen there.

### Legacy compatibility: dead-at-−∞
An existing serialized doc carrying old-shape `deletedRows: [id, …]` arrays loads by reading each listed
id as **dead with a sentinel minimum `livenessId` (−∞)** — so any real (later) revive out-ranks it, while
an untouched legacy tombstone stays dead. Such a doc **loads, projects identically, and round-trips**
through ADR 015 serialization. One old-format fixture is kept **permanently** as the compatibility
characterization; the real ones live in the frozen corpus at
`packages/collaboration/src/fixtures/` (read via `corpus()`, gated by `corpus.test.ts` — the
golden corpus formerly held under `tools/md-import`, retired by name in row 77).

### ADR-012 semantics, applied to island props
The §10 trade now covers rows, columns, and merges: **a same-agent undo dominates** the op it reverses
(the undoer allocates a strictly-higher counter under its own agent), and **cross-agent ties resolve by
agent precedence** (`pidCompare` is agent-first). Undo is therefore locally authoritative and globally
deterministic — the same guarantee atoms and marks already enjoy.

### The prop taxonomy rule (the rule userland island authors read)
Every island prop falls into exactly one shape, and its shape is dictated by how it changes:

| The prop is… | Model it as… | Convergence | Invertible? |
|---|---|---|---|
| **ordered** (positions matter) | a **sequence** (ordered id-list + tombstones) | id order | via the sequence |
| **grow-only** (only ever added) | a **set** (append-only, sorted) | union | adds invert to removes |
| **mutable** (value can change / un-set) | an **LWW register** (`{value, livenessId}`) | higher-id wins | remove ↔ revive symmetric |

**Corollary:** *every monotonic set is a register waiting for undo to find it.* A grow-only set is fine
until a delete needs to be undone — at which point its liveness must become a register. Reach for the
register the moment a fact can be un-set.

**Worked examples (both live in the tree):**
- `@zettel/island-table` — row/col/merge liveness are registers; `rowIds`/`colIds`/`merges` membership
  are sets; cell content is sequences (the slots).
- `@zettel/island-comment` — `resolved`/`resolvedBy` is a register (`setResolved` writes it LWW; undo
  restores the prior value through the same `invertChange` facet); the reply body is a sequence (a slot).

After this slice, **every mutable island fact in the codebase is register-shaped** — the rule is not
aspirational, it's the observed invariant.

### The invert facet
`IslandModelFacet.invertChange(island, change, alloc)` returns the inverse structural change (fresh ids),
or `null` if genuinely non-invertible (still a barrier — graceful). It routes through **one** dispatch in
`invert`, with **no per-island-type branch in core** — proven general by two independent island types
inverting through it (table axes/merges and comment `resolved`).

## Consequences

- **Island structural ops are undoable** — the `island` undo barrier is lifted for any type whose facet
  can invert; group undo interleaves island ops with text/marks.
- **Table convergence shifts from tombstone-always-wins to LWW** — strictly more consistent with the rest
  of the system (one LWW story), and the enabling change for revive/undo. The spans resolver is unchanged:
  its readers consult the register, its logic and notes are identical.
- **Serialization is unchanged at the ADR-015 boundary** — the register shapes are JSON-plain
  (`{ deleted: boolean, livenessId: {agent, counter} }` etc.); the canonical serializer handles them like
  any other prop, and legacy arrays load via the dead-at-−∞ rule. Nothing changes in the format contract.
- **Zero core convergence-semantics change** — the refactor lives entirely in `@zettel/island-table`; core
  only gains the `invertChange` facet contract and the barrier-lift generalization. The freeze/extract
  architecture's largest check to date.
