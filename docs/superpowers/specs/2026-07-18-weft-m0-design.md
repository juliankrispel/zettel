# Zettel M0 — Model + Fuzz Harness — Design Spec

*Date: 2026-07-18. Derives from `HANDOVER.md` (operational distillation of design doc "Draft 0.1", which was not present on disk at spec time). Where this spec and the handover conflict, the handover wins on architectural intent; this spec is the M0 realization decisions. The handover uses the placeholder "Weft"; the project name is now **Zettel** (see `docs/decisions/001-name-zettel.md`), reclaiming the name of its 2019–20 ancestor.*

## Goal

Kill or confirm M0's riskiest assumption — *marker-hierarchy + corrections stays coherent under concurrency* — before any UI. Produce runnable, testable, playable code: the pure-TS model, a pure projection engine, and a property-based fuzz harness, staged as a tracer bullet that thickens.

**M0 exit criteria (from handover §4):** 100k fuzz iterations clean, plus a written human-sampled verdict on whether corrections produce *reasonable* (not merely renderable) results.

## Settled inputs (not relitigated here — see handover §3)

Sequence is truth, trees are projections; continuous text; single-token markers with parent refs; validity is interpretation (corrections, never rejection); three-op algebra (`splice`/`mark`/`island`); offsets ephemeral, anchors durable; logically flat / physically sum-tree (sum-tree deferred to M1); marks Peritext-shaped; headless core, no DOM/framework imports in `@zettel/model`.

## Decisions made in brainstorming (2026-07-18)

1. **Sequencing: tracer bullet, then thicken.** Get the fuzz harness green on a real vertical slice first; add features one at a time, each landing with its own fuzz properties + regression tests.
2. **Convergence target: rebase-order-independence from slice one.** No CRDT backend in M0. "Convergence" means: for concurrent `T₁`, `T₂` from a common base, `apply(apply(base, T₁), rebase(T₂, T₁)) == apply(apply(base, T₂), rebase(T₁, T₂))` — identical resolved document *and* identical anchor resolutions. Splice-over-splice with bias is the first target.
3. **Anchor identity: per-position stable IDs (Peritext/CRDT-native).** Every inserted position gets a durable `PositionId = (agentId, counter)` at insertion. Runs are pure RLE *compression* over contiguous same-attributed positions and carry no identity of their own — so run split/merge is invisible to anchors. An anchor is `(positionId, bias)`; `offsetInRun` is derived, not stored. This makes anchor durability, rebase convergence, and future CRDT collab the *same* mechanism.

## Packages (start minimal, grow per milestone)

- **`@zettel/model`** — sequence interface, positions/runs/markers/islands, ops, transactions, anchors, rebase. Zero deps, no DOM. The conformance suite lives here and *is* the spec; backends import and run it. The naive array-of-runs reference store is folded in here for M0 (split into `@zettel/store-reference` at M1 when a second backend needs the interface).
- **`@zettel/projection`** — pure `(doc, overlays) → tree` + correction rules. Separate from day one so `model` never learns about trees.
- **`@zettel/fuzz`** — fast-check generators, property assertions, minimized-counterexample dumping, regression corpus.

**Tooling:** pnpm monorepo, TypeScript-first, latest TypeScript (exact version pinned at scaffold). pnpm `minimumReleaseAge: 4320` (3 days, minutes) in `pnpm-workspace.yaml` as a supply-chain guard. Vitest + fast-check from the first commit. TS strict. No classes where plain data + functions suffice (documents and transactions are values).

## Model core

- **PositionId** = `(agentId, counter)`, Lamport-style, monotonic per agent, never renumbered. Identity substrate for anchors and rebase.
- **Run** = `{ start: PositionId, text: string, attrs }` over a maximal contiguous same-attributed stretch of sequential IDs. Pure compression; no identity. Text is JS-native **UTF-16**, offsets are code-unit indices. Grapheme-aware *public* APIs deferred (open question); M0 arithmetic is UTF-16.
- **Marker** = `{id, type, attrs, parent?}`, single unpaired token at one position. **Island** = `{id, type, props, slots}`, each slot a full nested sequence. **Inline object** = zero-slot atom.
- **Op families:** `splice(at, delete, insert)`, `mark(add/remove, range, type)`, `island(slot structural edit)`.
- **Transaction** = `{ ops, meta: { origin, agent, undoGroup? }, selectionUpdate }` — immutable value with `invert(tx, docBefore)`, `compose(a, b)`, `rebase(tx, over)`.
- Fixture helpers build docs from runs, never per-char objects.

## Rebase & bias (convergence engine)

Splice-over-splice cases, all resolved by a **total deterministic order on stable IDs** (never arrival/wall-clock):

- **Disjoint** — shift offset by net length delta.
- **Coincident inserts** — order by `agentId` Lamport tiebreak, consulting each side's `bias`. Deterministic ⇒ order-independent.
- **Insert into deleted range** — the insert survives (never silently dropped), re-anchors to the collapse point per bias. Per-position IDs make "where did it go" well-defined.
- **Overlapping deletes** — intersection deleted once; each side deletes only the still-live remainder.

**Bias** `∈ {before, after}` on every anchor and splice endpoint; decides the side content sticks to at a coincident point. Exact boundary rules are pinned by the fuzz harness — an initial table is encoded, counterexamples correct it, each correction becomes a named regression test + ADR note.

**Anchor resolution under rebase** is asserted alongside document convergence: `(positionId, bias)` resolves identically across both application orders because IDs are immutable.

## Projection & corrections

- **Projection** (`@zettel/projection`, non-incremental at M0): pure `(doc, overlays) → tree`, single left-to-right pass over the resolved sequence; markers reconstruct hierarchy via `parent` refs; islands recurse into slots. Stateless; never mutates the doc.
- **Corrections**: deterministic projection-time rules that render weird configs sensibly instead of rejecting them; may *emit* ordinary undoable repair transactions, never silently mutate. M0 slice-1 set: empty-document (implicit empty paragraph), orphaned-parent (re-home to root). Full set (invalid nesting, marker-inside-island-slot) at slice 4.

## Fuzz harness

- **Generators**: random valid documents (run fixtures), random transactions, random *concurrent* transaction pairs (triples in slice 5) from a shared base.
- **Properties** per iteration: (a) convergence — both rebase orders yield identical resolved doc; (b) anchor stability — anchors resolve identically across both orders; (c) projection totality — never throws on any reachable state; (d) invariants — island-slot integrity, every live anchor resolves, no dangling `parent`.
- **Shrinking**: fast-check minimizes failures; minimized counterexample → corpus → committed named regression test.
- **Exit gate**: 100k iterations clean + written human-sampled correction verdict.

## Slice roadmap

- **Slice 0** — scaffold: pnpm workspace, three packages, TS strict, Vitest, one trivial passing test. Proves the toolchain.
- **Slice 1 (tracer bullet)** — PositionIds, text runs, one marker type (paragraph), `splice` only, transaction wrapper, `(positionId, bias)` anchors, trivial projection, fuzz harness asserting convergence + totality + anchor resolution over splice/splice pairs.
- **Slice 2** — marks (`addMark`/`removeMark`, expansion behavior); mark properties in fuzz suite.
- **Slice 3** — islands + inline objects + recursive slots; slot-integrity invariants; concurrent add-row/delete-column regression case.
- **Slice 4** — richer markers (heading/list-item + parent refs) + full correction set; named nasty cases (concurrent indent + turn-into + split) as regression tests.
- **Slice 5** — transaction triples, push to 100k clean iterations, write correction verdict → **M0 exit**.

## Open questions carried forward (decide in-session, log as ADRs per handover §6)

- Exact bias semantics at run boundaries / marker adjacency (fuzz-shaped).
- Grapheme/UTF-16 public API policy.
- Correction rule authoring model (plain functions vs declarative) and composition/tie-break.
- Undo grouping heuristics.

## Non-goals for M0

Sum-tree store (M1), incremental projection + overlays (M2), any input/DOM/view (M3+), WASM/CRDT backend, perf work before M1 benchmarks exist.
