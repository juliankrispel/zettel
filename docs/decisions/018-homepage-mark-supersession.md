# 018 — Homepage projection's seq-LWW mark supersession vs. model id-order `attributesAt`

- **Status:** Identified — a latent divergence between two mark-resolution semantics now coexisting in the running system. Project A's append-only gloss migration introduced seq-based LWW in the record projection; Project B's editor decorations surface the model's id-order LWW. Both are correct for their respective use cases today; a future data shape or edit pattern that diverges under the two orders must reconcile them.
- **Date:** 2026-07-25
- **Relates to:** [ADR 012](012-undo-barriers-and-delivery-order.md) (mark LWW caveat, id-order resolution via `pidCompare`), `tools/homepage/src/record.ts:marksInRange` (seq-order LWW), `packages/model/src/marks.ts:attributesAt` (id-order folding via `pidCompare`), `tools/collab-proto/src/doc-dir.ts:loadDoc` (`(seq, agent, counter)` sort), `tools/homepage/web/mark-decorations.ts` (editor-surface mark rendering), `docs/superpowers/specs/2026-07-24-gloss-as-island-design.md` (Project A, append-only gloss migration), `docs/superpowers/specs/2026-07-25-editing-surface-design.md` (Project B, editor inline-mark decorations).

## Context

The inline-mark system has two resolution paths — **record projection** and **model folding** — that differ in how they break ties when multiple ops target the same mark (type, span):

1. **Project A's record projection** (`tools/homepage/src/record.ts:marksInRange`, lines 126–145): iterates `doc.markOps` in order and keeps the last op for each (type, start, end) triple. Because `loadDoc` sorts txns by `(seq, agent, counter)` before applying them, the ops array is guaranteed to be in `seq` order (a Lamport clock); thus **last op = highest `seq` = LWW**.

2. **Model's folding** (`packages/model/src/marks.ts:attributesAt`, line 29): folds `doc.markOps` by iterating them and retaining the op with the highest `pidCompare` sort — i.e., **id-order LWW** (agent name, then counter).

These two orderings **diverge**: an agent with a lexicographically earlier name can mint high-counter ids, but low-seq txns. Under seq-order, those ops lose; under id-order, depending on counters, they may win.

## Why the divergence exists

Project A's append-only gloss migration (Task 7, `cc/gloss-migrate` agent) relies on seq-order to work correctly. Migration appends `remove` + `add` pairs under a fresh agent (`"cc/gloss-migrate"`) to retire old marks and introduce island-backed gloss marks. An id-order resolution would let the older op win — because `"cc/gloss-migrate" < "import/html"` lexicographically — even though chronologically (seq) the migration's ops arrived later. Seq-order LWW is what makes "retire old, add new" produce the intended behavior.

The divergence was latent and correct to leave unresolved: **the homepage renders gloss only through the record projection path** (`record.ts`'s `marksInRange`), never through the model's `attributesAt`. The migration could rely on seq-order, and no observability gap existed.

## New in Project B: coexistence

Project B's editor surface introduces inline-mark decorations (`tools/homepage/web/mark-decorations.ts`, lines 1, 9, 18) that fold the live doc's mark state **via the model's `attributesAt`** — not the projection. The editor now uses the id-order resolution.

For the current dataset, both orders agree: each span has exactly one `add` op per (type, range), so there is no tie to break. The coexistence is transparent.

But a future edit or migration that appends a competing op for the same (type, range), or any test/fixture that encodes such a race, will observe a discrepancy: one system will show the mark as superseding the other, depending on which resolution rule fires. Any **unification** (whether the record adopts model folding, or the editor adopts record projection, or both converge to a third order) must account for this.

## Consequences

- **No immediate action required.** The coexistence is safe as long as the dataset has at most one op per (type, range) and no concurrent add/remove races.
- **On future unification:** decide whether seq-order (record projection) or id-order (model folding) becomes the canonical semantics, or introduce a third total order that makes both converge. Document the choice in a follow-up ADR and update the weaker path (editor decorations or record projection) to use it.
- **Test coverage:** a concurrent-mark fuzz test (if added) should verify that both paths agree, or deliberately document and isolate any agreed-upon order divergences.
