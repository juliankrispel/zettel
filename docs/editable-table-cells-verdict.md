# Editable table cells verdict — nested bindings lift path-prefixed ops onto one doc

- **Status:** Written for human sign-off (Julian) — the editable-table-cells exit deliverable (Task 8).
- **Date:** 2026-07-23.
- **Scope:** `@zettel/model` (lift the path-scoped-op undo barrier), `@zettel/fuzz` (the round-trip
  differential), `@zettel/view-dom` (table render/reconcile, the parameterized input pipeline,
  cell bindings, cross-host undo, demo page + e2e). Measured: **608 unit tests passed (6 skipped);
  40 Playwright scenarios in real Chromium**; `tsc -b` (whole workspace) clean.
- **Basis:** the DX brief's "Island — a door to another document" model ("*inside an object
  boundary the binding is sole writer; `contenteditable=false` shell, browser never mutates
  inside, view never looks inside*"); ADR 004 (island op registry) — still Proposed; ADR 006 (the
  liveness register).

## What shipped

Table cells are editable. A `"table"` island renders as a `contenteditable=false` `<table>`
shell whose `<td>` cells are `contenteditable=true` **nested editing bindings**, each over its own
slot `Doc`. A keystroke in a cell lifts a **path-prefixed op** (`path: [{islandId, slotId}]`) onto
the ONE outer doc through the shared apply/history/allocator — so undo, attribution, and
convergence all operate on a single document. The `ce=false`/`ce=true` nesting makes a
cross-boundary selection (outer text ∪ a cell interior) **unrepresentable by construction** — the
model's "ops are path-scoped to one doc" reality is enforced by the DOM, not policed above it
(real Chromium confirmed the clamp: a drag from outer text into a cell stays entirely in its
origin host, `spansHosts: false`).

## The model barrier-lift (Tasks 1–3)

Path-scoped ops were undo **barriers** (`invert` returned `{barrier:true}` for any transaction
containing one). This slice lifted that for `splice` and `mark`:
- `opInvertible` → `splice || mark` (path no longer disqualifies; `island` structural ops stay
  barriers — structural undo is a later slice).
- **Splice inverse** carries `op.path` (revive/delete recurse into the same slot).
- **Mark inverse** — the asymmetric case — resolves the slot doc *along the path*
  (`docAtPath(states[i], path)`), inverts there (so `invertMarkOp`'s prior-mark-state read and its
  boundary-expansion are correct in slot space), then re-attaches the path.
- Un-pathed inversion is byte-identical; no `applyOp`/store/`attributesAt` change.

Proven by a `@zettel/fuzz` differential (1500 runs): `apply(after, invert(t).tx)` round-trips to
the exact prior doc over random path-addressed cell edits — splice + mark, ≥2 cells, multi-op
transactions — with an **independent live-atom oracle** (not read off the op's own path).
Non-vacuity proven by two sabotages (drop the mark slot-doc resolution; drop the path off the
splice inverse), each failing the round-trip. A non-obvious anchor subtlety was caught and pinned:
a `[0, n)` cell mark collapses both anchors to `doc-start`/`doc-end` sentinels that resolve
correctly regardless of which doc is passed — vacuous; the tests use an in-doc position ref
(`[1, 2)`) so pre-fix yields *zero* inverse ops and genuinely fails.

## The view (Tasks 4–7)

- **Render/reconcile:** the table renders `ce=false` `<table data-z-island>` + `ce=true`
  `<td data-z-cell="agent:counter|slotId">`; the ROOT OffsetMap records the whole table as **one
  opaque position** (cell interiors go into a throwaway map, never merged — matching the live
  projection counting an island as one live offset), so the flat caret/offset stack is untouched.
  Reconcile classifies `data-z-island` separately in `partitionChildren` and keeps cell hosts
  reference-stable, never descending inside. Non-table islands keep the `￼` placeholder.
- **Parameterized pipeline (the crux refactor):** mount's input/selection/sync loop was extracted
  into one internal `createBinding(hostEl, ctx)` — root and cells share the **same
  implementation**, not a fork. The single doc/history/allocator/undo-stacks stay mount-owned via
  closure; `ctx` supplies the doc-view (`getDoc`/`project`/`pathPrefix`) and the commit seams
  (`commit(txn)` + `applyHistory`). The root's behaviour is **byte-for-byte identical** to before —
  proven by the entire pre-existing suite staying green with **zero test edits**.
- **Cell bindings:** each live cell gets a second `createBinding` whose `getDoc` is the slot doc
  (`docAtPath`), whose `project` is a pure `project(slotDoc)` (so its projector cache can't collide
  with the root's), and whose `commit` path-prefixes every op (`[...prefix, ...(op.path??[])]`)
  before the shared apply. Routing (`isForeign`) makes exactly one binding act and is a genuine
  no-op on table-less docs. Per-cell incremental discipline holds (an edit in one cell writes DOM
  ≤ its dirty blocks; the sibling cell's `<td>`/`<p>`/text-node stay reference-stable — the
  non-vacuity twin; the caret survives the cell reconciling).
- **Cross-host undo (pin 4):** undo units are tagged with their owning binding; caret restoration
  focuses the owning host and writes through its map, while the model history stays single and
  shared. Driving the seam through real `Cmd/Ctrl+Z` surfaced a second real bug — a cross-host undo
  fired twice (the paired `historyUndo` beforeinput arrives a task later, on a different binding,
  after the microtask `handled` dedupe had cleared) — fixed with a task-boundary-surviving
  consume-on-pair dedupe (`urHandled`), scoped to z/historyUndo/historyRedo only, leaving the other
  gestures' `handled` path untouched. The e2e proves: type in cell A → outer → cell B, then three
  undos unwind B/outer/A with the caret in the **right host** each time, `escapes() === 0`.

## Findings named

Per-task reviews (sonnet for model/render, opus for the two crux view tasks) ran clean modulo the
items below. The **final whole-branch review (opus)** confirmed all six binding invariants and
found **one blocking defect**, now fixed:

- **[Fixed — blocker] Cross-binding burst coalescing.** The per-binding burst-continue decision
  (`continues`) read per-binding `lastGroup`/`lastCaretAfter` that aren't reset when focus leaves a
  binding, so `type-in-B → type-in-A → click-back-in-B → type contiguously` reused B's undo group
  across non-contiguous bursts — violating history.ts's documented `unitId`-uniqueness contract
  (undoing B's second edit would mark B's *whole* group undone, leaving B's first edit
  un-undoable, and desyncing the view undo stack from the model log). Reachable by a natural
  gesture; no doc-data loss, but a broken undo guarantee on the slice's headline feature. **Fixed**
  (`18482df`) by gating `continues` on the shared undo-stack tail being owned by this binding
  (`tailOwnedByMe`) — flat-path-neutral (one binding ⇒ always true), with a regression test proven
  to fail without the guard (undo lands the caret in the wrong cell) and pass with it.
- **[Fixed — cosmetic]** a stale comment (Ctrl+Z "consults `handled`" → now `urHandled`).

No Critical/Important remained after the fix.

## Deferrals (each with a cause)

- **Cell selection** (the rectangle-of-cells kind: `Selection` becomes `TextSelection(doc, range) |
  CellSelection(island, rect)`, and "bold these cells" is one transaction of N path-scoped ops that
  undoes atomically and converges per-cell) → its own follow-up slice; this slice's selection type
  is **text-within-one-doc only**. The cross-boundary ground truth is *characterized* (measured,
  `spansHosts: false`) as the foundation that slice builds on.
- **Structural commands** (insert-table, add/remove row/column) → the ops exist
  (`applyTableChange`); wiring them to the editor API + UI is a follow-up. (Structural `island` ops
  remain undo-barriers — their inversion is that slice's work.)
- **Tab navigation** between cells → follow-up; the e2e places carets by click.
- **Inline (mid-line) editable islands** → brief-out-of-scope (void chip + popover interim).
- **Table insertion UI / dynamic tables** → the seed is a fixed fixture. (A latent consequence: a
  cell binding created *after* `observer.observe()` would miscount its constructor reconcile as an
  escape — unreachable with fixture-only tables; flagged for the structural-commands slice. And
  nested-table cells would misroute — `ensureCells` discovers a single-step prefix only — flagged
  for a genuinely-nested-islands slice.)
- **The plugin DX for a new island type** — tables are still a hardcoded `islandType === "table"`
  special-case in projection + render + model (ADR 004's `defineIsland` registry is Proposed, not
  built). This slice reused/produced island-type-agnostic *view* machinery (the ce-shell +
  `createBinding` nesting) but did not generalize the structural/projection/render dispatch. A
  registry slice is the natural next step.
- **Convergence scope note:** the e2e proves order-independence at the model layer via `__apply`
  for both agents (the brief sanctioned the hook); a live-local-edit-vs-remote reconcile is not
  directly exercised.
- **Pre-existing, out of scope (has a follow-up ticket):** `invertMarkOp` mis-inverts a single
  transaction composing two overlapping same-value mark adds with an intervening delete+revive
  (reproduces on a plain non-island Doc — path-independent). The fuzz corpus routes around it (one
  mark per burst); tracked separately.

## Bottom line

Editable table cells ship on the brief's architecture: a `ce=false` `<table>` shell with `ce=true`
nested cell bindings that lift path-prefixed ops onto the **one** outer doc, so undo, attribution,
and convergence stay unified — with impossible cross-boundary selections unrepresentable by
construction rather than policed. The model's path-scoped-op undo barrier is lifted and fuzz-proven
(including the mark-inversion-along-a-path asymmetry); the M3.1-hardened flat path is provably
untouched (whole suite green through a large refactor, zero test edits); per-cell incremental
discipline and a host-aware cross-host undo seam hold in real Chromium. Across 608 unit tests and
40 real-Chromium scenarios, with the one final-review undo-conflation defect found and fixed before
merge. Cell selection, structural commands, and the island-plugin registry are the named next
slices.
