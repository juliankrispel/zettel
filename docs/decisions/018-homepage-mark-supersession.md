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

## Correction — 2026-07-25 (measured, Project C Landing 3)

Landing 3 built the differential this ADR's "Test coverage" consequence asked for
(`tools/homepage/test/mark-resolution-differential.test.ts`) plus probes. Three claims above are wrong
about the running system. Full write-up: [mark-lww-atemporality-finding.md](../mark-lww-atemporality-finding.md).

1. **"The ops array is guaranteed to be in `seq` order; thus last op = highest `seq` = LWW" (Context §1) —
   true of the in-memory doc after `loadDoc`, false of what the renderer iterates.** `serialize()` sorts
   `markOps` by `pidCompare` ([serialize.ts:24](../../packages/model/src/serialize.ts), "canonical log
   order") and **every** render path serializes first: `renderHomepage(serialize(doc), chrome)`
   ([publish.ts:38](../../tools/homepage/src/publish.ts)), and the web client identically. So
   `marksInRange`'s "last op wins" resolves to the **`pidCompare`-max**, not the highest `seq`.
   `record.ts` is *not* a seq-LWW resolver in the publish path; it is an id-order resolver with a
   coarser key.

2. **"Seq-order LWW is what makes 'retire old, add new' produce the intended behavior" (§ Why the
   divergence exists) — false; the migration's retirement does not survive canonicalization.** Probed:
   with the original mark minted by `import/html` or `claude-cowork` — which between them mint **all 25
   gloss-family marks in the live record** (23 `gloss` + 2 `xrefgloss`; `import/html` 23 in `base.json`,
   `claude-cowork` 2 in txns) — the post-`serialize` winner is the **original** `add`, so the migration
   is reverted at render. It only wins where the original author's agent name sorts *below*
   `cc/gloss-migrate`, which neither does. The
   migration's header comment (lines 29-36) documents the append-order mechanism it relies on; that
   mechanism does not exist at read time. Pinned as a failing `todo` in
   `tools/homepage/test/gloss-migration-lww.test.ts`.

3. **"A competing op for the same (type, range) … will observe a discrepancy" (§ coexistence) — inverted.**
   For same-`(type, range)` competition the two paths **agree**, because both reduce to `pidCompare`-max;
   what they agree on is the older, higher-agent op. The actual divergence surface is
   **overlapping-but-different-range** same-type marks, where `marksInRange` keeps *both* (distinct
   `type|s|e` keys) while `attributesAt` collapses to one winner per offset. That case is the differential's
   committed positive control.

   Consequence 1 of this ADR ("safe as long as the dataset has at most one op per (type, range)") is
   therefore **already out of date**: the live record contains **two contended `comment`-anchor groups**
   (5 ops and 2 ops). They are safe only because both are same-agent (`julian`), where counter order is
   monotonic — and they are invisible to the differential because `comment` ∉ `INLINE_TYPES`, so only
   `attributesAt`-based readers (the editor's mark decorations, this ADR's § "New in Project B") resolve
   them at all. Record audit (committed `0469f45`; `txns=86 · positions=12716 ·
   digest=sha256:f5dd53e526c7bc3b`): 87 mark ops (85 `add` + 2 `remove`), 23 live `comment-thread`
   islands, 75 blocks / 59 inline marks, 8 tombstoned runs.

4. **A fourth divergence axis this ADR does not name: the two paths do not share an offset space, and
   `marksInRange`'s is wrong.** The differential reports **DISAGREE: 2** on the two blocks holding
   intra-block tombstones. Disposed by comparing covered text rather than indices: block 18 (the
   dateline) is **vacuous** — zero inline marks on both sides. Block 19 (the opening paragraph, 40 dead
   positions) is a **real defect**: `record.ts:98` builds its offset index over *all* runs including
   tombstones while the block's text is live-only, so two glosses land +40 off their words
   (`interpretation at read time` → `writing the record. The mod`; `100,000-block document` → `sation
   bit-identical t`) and a third is dropped past the block-range gate. `attributesAt` is correct on all
   three. This is orthogonal to the LWW-order question and to this ADR's framing, and it makes
   republishing unsafe until fixed (the shipped page predates the edits, so it is still correct).
   Consequence for this ADR's Consequence 2: "which order becomes canonical" is not the only
   unification question — the projection's *coordinate system* has to be fixed regardless of which
   order wins.

## Sibling rule — nesting order at identical ranges (2026-07-26)

> At identical ranges, mark nesting order is projection *policy*, not a fact the mark set determines.

Distinct from everything above — this ADR is about which of two competing ops **wins**; this is about
two ops that both **live**. Two marks over the *exact same* span (e.g. a `link` and an inner `xref`
over the same text) carry no intrinsic order; the record does not say which nests inside which. The
renderer must supply that order. Both projections in this repo already do, independently:
[`inline.ts:36-41`](../../tools/homepage/src/inline.ts) captures each mark's source open-sequence and
re-emits outer-first; [`render.ts:18-19`](../../packages/view-dom/src/render.ts) fixes a canonical
`<strong>`-outside-`<em>` order so identical attrs always yield identical DOM (reconcile stability).
Any projection that turns co-extensive marks into nested markup owns that choice; the mark set does
not make it for you.

Filed from [homepage-record-followups.md § 3](../homepage-record-followups.md) (2026-07-24).

**Bearing on unification (Consequence 2).** The choice is not "seq-order vs id-order" — there is no
seq-order resolver in the publish path to choose. It is: keep `pidCompare` and accept that the newest
append doesn't win, or give the LWW key a temporal component / make `remove` unconditional retirement.
That is a model-semantics decision ([first-principles](../first-principles.md) docket 002, ADR 012 §(c)),
and it is Julian-gated. **A standing freeze is in force** meanwhile: do not run the gloss migration
against the live record, and do not compact/re-serialize `base.json`.
