# Editable table cells — nested editable bindings

- **Status:** Approved for planning (Julian), 2026-07-22. Editor/view-layer slice on the M4
  island substrate. New branch `editable-table-cells` off `main`.
- **Relates to:** ADR 004 (island op registry), ADR 006 (the liveness register); the
  [DX API brief](../../devx-api-brief.md) §"Island — a door to another document" ("*inside an
  object boundary the binding is sole writer; `contenteditable=false` shell, browser never
  mutates inside, view never looks inside*"); the M3.1 selection/mount campaign (the flat,
  single-doc contenteditable path this slice must NOT disturb).

## Purpose

Tables already exist end-to-end in the **model and projection** — `tableIsland`,
`applyTableChange` (add/remove row/col with tombstones), `cellAt`, `liveRowIds`/`liveColIds`,
and a projected `IslandNode.grid: ProjTree[][]` (rows × cols, each cell a fully-projected
sub-tree). What is missing is entirely **view-side**: `view-dom` renders every island — tables
included — as a single placeholder glyph `￼` (`render.ts`'s `captureInline`, "*islands are
M4*"), and `mount` is a single-root `contenteditable` loop whose selection/offset stack knows
nothing about a cell's nested slot `Doc`.

This slice makes table cells **editable**, by the brief's architecture: the table renders as a
`contenteditable=false` `<table>` shell whose cells are `contenteditable=true` **nested
editing bindings**, each over its own slot `Doc`, lifting edits to **path-addressed ops on the
one outer doc** so undo, attribution, and convergence stay unified. The `ce=false`/`ce=true`
nesting makes a cross-boundary selection (outer text ∪ a cell interior) **unrepresentable by
construction** — the model's "ops are path-scoped to one doc" reality is enforced by the DOM,
not policed above it.

## Grounding (measured, not assumed)

- **The model routes edits into cells already.** `applyOp` recurses: an op carrying
  `path: [{islandId, slotId}, …]` is applied to the nested slot doc (`applyOp(slot, {…op, path:
  rest})`) and the island run is rebuilt (`ops.ts:39-62`). `cellKey(rowId, colId)` is the
  slotId. This is recursive (nested islands work).
- **But path-scoped ops are NOT invertible today — they are undo BARRIERS.** `transaction.ts:
  19-21`: `opInvertible = !(op.path && op.path.length) && (op.op === "splice" || "mark")`, and
  `invert()` returns `{barrier: true}` for a transaction containing any non-invertible op
  (`transaction.ts:61`). So a cell edit currently cannot be undone through the unified history.
  Lifting this barrier is in scope (the brief's "island-undo barrier").
- **Splice vs. mark inversion asymmetry.** `invertSplice` (`transaction.ts:48`) reads only the
  op itself → the inverse just needs `op.path` carried onto it. `invertMarkOp` reads the doc
  state *before* the op to recover prior mark state → for a path-scoped mark it must resolve the
  slot doc *along `op.path`* first, invert there, then re-attach the path.
- **Projection already emits the grid.** `IslandNode.grid` (`tree.ts`) is `ProjTree[][]` for a
  `"table"` island; `segment.ts`/`projector.ts` build it from `liveRowIds`/`liveColIds` ×
  `cellKey`. No projection change is needed.
- **`mount` is a single-root loop.** `rootEl` is made `contenteditable=true`; `beforeinput` →
  `preventDefault` → `planEdit` → `apply` → `syncDom`; selection resolves DOM points to a single
  flat offset space of the outer doc (`blockKeyOf` walks up to `rootEl`). All of it is scoped to
  one doc — the parameterization target.

## Scope

**In (`@zettel/model`):** lift the path-scoped-op undo barrier — `opInvertible` accepts
path-scoped `splice`/`mark`; `invert` threads `op.path` onto the splice inverse and resolves the
slot doc along the path for the mark inverse. Fuzz differential over path-addressed cell edits
(undo/redo convergence; mark-along-a-path explicitly).

**In (`@zettel/view-dom`):**
- `render.ts`/`reconcile.ts`: a `"table"` island → a `contenteditable=false` `<table><tr><td>`
  shell whose `<td>` **cell hosts** are `contenteditable=true` and **opaque to the root** (the
  root renders/keeps them but never descends into or reconciles their interior); cell hosts stay
  **reference-stable** across outer edits. Non-`table` islands keep the `￼` placeholder.
- `mount.ts`/`selection.ts`: extract the core input loop into a form parameterized by
  **(hostEl, pathPrefix, doc-view)** — ONE implementation, not a fork. The **root mount owns the
  single doc + history + allocator**. When the projection contains a table, mount creates one
  **cell binding** (`{mount, update, destroy}`) per live cell; each projects/reconciles its own
  slot doc (`cellAt`) into its host, resolves selection against its host (slot-offset space), and
  on `beforeinput` runs the same `planEdit` machinery against the slot doc, **prefixes each op's
  path** with `[{islandId, slotId}]`, and applies to the **outer** doc via the root's shared
  `apply`/history/allocator. Routing: each binding handles only edits whose selection is within
  its host and not descended into a nested `ce=true` host.

**In (demo + e2e):** a seeded fixed table (a **fixture** — no insertion UI); the convergence,
undo-seam, cross-boundary-selection-characterization, and per-cell incremental gates below.

**Out (deferred, each with a reason):**
- **Cell selection** (the rectangle-of-cells kind: `Selection` becomes a union
  `TextSelection(doc, range) | CellSelection(island, rect)`, and "bold these cells" is one
  transaction of N path-scoped ops that undoes atomically and converges per-cell) → its own
  follow-up slice; designed later, NOT smuggled in. This slice's selection type is
  **text-within-one-doc only**.
- **Structural commands** (insert-table, add/remove row/column) → the *ops* exist
  (`applyTableChange`); wiring them to the editor API + UI is a follow-up.
- **Tab navigation** between cells → follow-up; the e2e places carets by click.
- **Inline (mid-line) editable islands** → brief-out-of-scope; the interim there is a void chip
  + popover.
- **Table insertion UI / dynamic tables** → the seed is a fixed fixture.

## Architecture

### A. Model — lift the path-scoped-op undo barrier
1. `opInvertible(op)` → `op.op === "splice" || op.op === "mark"` (drop the path exclusion).
2. Splice inverse: `invertSplice` produces the inverse Splice AND carries `op.path` onto it, so
   the inverse's revive/delete recurse into the same slot. (The intermediate-state walk in
   `invert` already exists; splice inversion doesn't read it.)
3. Mark inverse: in `invert`, for a path-scoped mark op, resolve the slot doc by walking
   `op.path` from `states[i]` (the before-state), call `invertMarkOp` against that **slot doc**,
   then re-attach `op.path` to every inverse op it returns. (An un-pathed mark op is unchanged.)
4. No change to `applyOp`, the store, or `attributesAt`.

### B. View — render + reconcile the table shell
- `render.ts`: `captureInline`, for an `IslandNode` with `islandType === "table"`, emits a
  `<table>` (with `<tr>`/`<td>` from `grid`'s dimensions), `contenteditable=false` on the table
  shell, each `<td>` a `contenteditable=true` cell host carrying a stable data attribute keyed by
  `islandId` + `slotId` (so reconcile and the binding registry can match it). The root records the
  cell host in the OffsetMap as an opaque boundary — it is NOT descended for caret resolution
  (the root's flat offset space treats the whole table island as one position, exactly as the
  live projection already counts an island as one live offset). Non-`table` islands keep `￼`.
- `reconcile.ts`: the table shell + its cell hosts are matched by their stable keys and kept
  **reference-stable** across outer edits; the root reconcile never touches a cell host's
  interior (the binding owns it).

### C. View — parameterized input pipeline + cell bindings
- **Parameterize, don't fork (pin 1).** Extract the current `mount` core — the `beforeinput`
  valve (with its `getTargetRanges`/counter machinery), `planEdit` call, `apply`, `syncDom`, and
  the selection read/write — into an internal `createBinding(hostEl, ctx)` where `ctx` supplies:
  the current doc-view for this host (root: the outer doc; cell: `cellAt(island,row,col)`), the
  `pathPrefix` (root: `[]`; cell: `[{islandId, slotId}]`), and a `commit(ops)` that path-prefixes
  and applies to the ONE outer doc through the shared history/allocator. The public `mount`
  builds the root binding with `pathPrefix []`.
- **Root owns everything authoritative.** One outer `doc`, one history/undo stack, one
  allocator, all in the root mount. Cell bindings are thin editing surfaces: they never own a
  doc or history; they read their slot doc for projection/selection and emit **path-prefixed ops
  upward**.
- **Cell binding lifecycle.** After each outer-doc change, the root re-projects; where the tree
  has a table island, it ensures a cell binding exists per live cell (`{mount}` on first
  appearance, `{update}` to hand it its fresh slot doc so it reconciles its host, `{destroy}` when
  a cell host goes away). For this slice the table is fixed, so bindings are created once and
  updated on every outer change.
- **Selection scoping.** `selection.ts`'s `domPointToOffset`/`offsetToDomPoint`/`blockKeyOf`
  become parameterized by the host they resolve against (walk up to the binding's host, not
  always `rootEl`), so a cell binding resolves carets in its slot doc's offset space. The root
  binding is unchanged behaviourally (host === rootEl).
- **Routing.** A binding's `beforeinput`/`selectionchange` handler runs only when the current
  selection is inside ITS host and not inside a nested `ce=true` descendant. Because a cell is
  `ce=true` inside a `ce=false` shell inside the root `ce=true`, the browser scopes a selection to
  exactly one editing host; the root bails on cell edits and each cell ignores the others.

### D. Doc-purity / unified history
- Every cell edit is a path-prefixed op on the ONE outer doc, applied through the ONE history and
  allocator → undo/redo, attribution (`authorOf`/`deleterOf`), and CRDT convergence all operate on
  a single doc. There is no per-cell history and no second allocator (the unified id clock stays
  one clock). No model behaviour change beyond the barrier-lift in §A.

## Gates

- **Barrier-lift differential (`@zettel/fuzz`, model-only):** random path-addressed edits into a
  table's cell slot docs — splices AND marks — satisfy `apply(d, invert(t)) === d` (round-trip to
  the exact prior doc, by deep structural equality), and undo→redo→undo converges. The corpus MUST
  include a path-scoped **mark** op (the invert-along-a-path case), a multi-op transaction mixing a
  cell splice and a cell mark, and edits into ≥2 distinct cells. Generous `numRuns`.
- **Render (unit):** a `"table"` island projects/renders to a `<table>` with the right
  `<tr>`/`<td>` shape; the table shell is `contenteditable=false`; each cell host is
  `contenteditable=true` with its stable `islandId|slotId` key; a non-`table` island still renders
  the `￼` placeholder. Cell host elements are reference-stable across an unrelated outer edit
  (reconcile test).
- **Cell edit round-trips to a path-addressed op (unit/integration):** typing in a cell host
  produces a `splice` op with `path === [{islandId, slotId}]` applied to the outer doc; the outer
  doc's island slot doc gains the text; `project(outerDoc)`'s grid cell reflects it; the root's
  own flat offset space still counts the table as one position (outer selection unaffected).
- **Per-cell incremental discipline (pin 5):** an edit inside one cell writes DOM for ≤ the dirty
  blocks *within that cell* (the cell binding's own `touched`/`removed` counters), with the
  non-vacuity twin (a clean sibling block/cell is reference-stable and untouched); the caret
  survives a cell reconciling under it.
- **Undo seam (pin 4, real Chromium):** type in cell A → type in the outer text → type in cell B;
  three undos walk the unified history in reverse (undo B, undo outer, undo A), each landing the
  caret correctly in the right host; `escapes() === 0`.
- **Cross-boundary selection characterization (pin 2, real Chromium):** a test that starts a drag
  in outer text and ends inside a cell, and RECORDS what the browser actually produces (captured,
  asserted as the observed shape — e.g. the selection collapses to one host, or is refused) — to
  document that the `ce=false`/`ce=true` nesting makes a spanning selection unrepresentable. Not
  yet interpreted into behaviour; this pins the ground truth the future cell-selection slice
  builds on.
- **Convergence e2e (pin 6, real Chromium):** two agents editing DIFFERENT cells of one table
  converge to the same doc (both orders); then two agents editing the SAME cell converge
  (path-addressed ops into one slot doc merge per the slot's own CRDT).

## Success criteria / verdict

Table cells are editable via nested `ce=true` bindings inside a `ce=false` `<table>` shell, each
lifting **path-prefixed ops onto the one outer doc** so undo/attribution/convergence stay unified;
the path-scoped-op undo barrier is lifted and fuzz-proven (including mark-inversion-along-a-path);
the input pipeline is parameterized (one implementation, root + cell share it); per-cell
incremental discipline holds; the undo seam walks unified history across the boundary; the
cross-boundary selection ground truth is characterized; and two agents converge in different and
same cells. The verdict confirms the reading — impossible cross-boundary states are
unrepresentable by construction, not policed — and names the deferrals (cell selection, structural
commands, Tab nav, inline islands, insertion UI).

## Deferrals

Cell selection (`TextSelection | CellSelection`, N-path-op transactions) → next table slice.
Structural commands (insert-table, add/remove row/col) → follow-up (ops exist). Tab navigation →
follow-up. Inline editable islands → brief-out-of-scope (void chip + popover interim). Table
insertion UI / dynamic tables → follow-up (seed is a fixture).
