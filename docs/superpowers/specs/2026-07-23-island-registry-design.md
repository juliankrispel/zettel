# defineIsland registry — cut the seam, port table as the readable reference

- **Status:** Approved for planning (Julian), 2026-07-23. Architecture slice (a behaviour-preserving
  refactor). New branch `island-registry` off `main`.
- **Relates to:** [ADR 004](../../decisions/004-island-op-registry.md) (island op registry — the
  `defineIslandType(type, {ops, corrections, project})` proposal this slice builds and *extends* to
  cover render + binding); the [editable-table-cells verdict](../../editable-table-cells-verdict.md)
  (the ce-shell + `createBinding` cell machinery whose contract this seam exposes); the DX brief's
  "Island — a door to another document" and "`defineIsland` render contracts".

## Purpose

Tables are welded into the core: `islandType === "table"` is string-dispatched inside
`projection/segment.ts`, `projection/projector.ts`, `projection/repairs.ts` (`liveSlots`), and
`view-dom/render.ts` + `mount.ts`, and table-specific structural code lives in `model/islands.ts`.
There is no extension seam and no userland module — a second island type would require editing all
three core packages.

This slice **cuts the seam**: each core package gains a registry keyed by `islandType`, every
current table dispatch routes through it, and table becomes the **first registrant — a single,
readable reference module** collocating its ops, corrections, projection, DOM render, and editable-
interior binding. The goal, beyond "no more `if (table)` in core", is the **legibility bar**: a
userland developer must be able to *read the table module top to bottom and understand the whole
extension*. Behaviour is identical — the whole suite stays green.

## Grounding (measured, not assumed)

- **Rebase already handles island ops generically** (`model/rebase.ts:71` — "mark/island ops rebase
  trivially"): convergence happens at `applyTableChange` (deterministic `insertOrdered` + sorted,
  idempotent `addDead`), so the registry does **not** feed rebase. Field-touch metadata is for
  legibility + fuzz generators, not per-type rebase code.
- **Package graph is clean linear:** `model ← projection ← view-dom ← editor`, no cycles, no
  existing registry (greenfield).
- **The five dispatch sites** (all `islandType === "table"` or table-symbol use): `model/islands.ts`
  (structural ops, `TableProps`, `applyTableChange`); `projection/segment.ts` + `projector.ts`
  (grid-building via `liveRowIds`/`liveColIds` × `cellKey`); `projection/repairs.ts` `liveSlots`
  (table-specific correction slot enumeration); `view-dom/render.ts` (`<table>` DOM) + `mount.ts`
  (`data-z-cell` cell-binding lifecycle).
- **Slot ids are opaque to core.** `docAtPath(doc, path)` walks `slots[slotId]` by string; `cellKey`
  (which *produces* the slotId) is table-specific and can move into the reference module while core
  treats slotIds as opaque.

## Scope

**In:** three per-layer registries + one reference table module + routing all five dispatch sites
through the registries, behaviour-identical.
- **`@zettel/model`:** an island *model-facet* registry — `applyChange(island, change)` + declared
  field-touches; the `op:"island"` apply path (`ops.ts`) dispatches to it. Move `applyTableChange`,
  `TableChange`, `TableProps`, `tableIsland`, `cellKey`, `liveRowIds`/`liveColIds`, `cellAt`,
  `tableCells`, `addRow`/`addColumn`/`removeRow`/`removeColumn` OUT of core into the reference
  module. Core keeps the generic `IslandRun`, `Path`, `docAtPath`, and the registry.
- **`@zettel/projection`:** an island *projection-facet* registry — `project(island)` (→ the
  projected node, e.g. the grid), `liveSlots(island)` (for `repairs.ts`), `corrections(island)` (if
  a type has structural corrections; table's are none today). `segment.ts`/`projector.ts`/`repairs.ts`
  dispatch through it.
- **`@zettel/view-dom`:** an island *view-facet* registry — `render(node, …)` (→ the DOM shell +
  cell hosts) and `binding` (the editable-interior contract the cell bindings consume). `render.ts`
  and `mount.ts` dispatch through it.
- **The reference module** (`packages/view-dom/src/islands/table.ts` for now — the layer that can
  import every facet it needs without dependency inversion): collocates all of table's facets and
  exports `registerTableIsland(registries)`. Written **as if it were already `@zettel/island-table`**.

**Out (deferred, each with a reason):**
- **A second island type (`figure` = media slot + editable caption slot), freezing the seam syntax,
  and extracting `@zettel/island-table`** → the next slice (per the "2 now, 1 later" decision; ADR
  004's "validate against a second type before freezing"). Extraction is then a mechanical file-move.
- **Merged cells / spans corrections** (deleted merge anchor, non-rectangular spans) → still paper-
  designed in ADR 004; not built.
- **A structural-commands surface** (`insertTable`/add-remove row-col on `MountHandle`; lifting the
  `island`-op undo barrier) → separate slice.
- **`@zettel/editor` island serialization** (still throws on island runs) → separate.

## Architecture

### A. Three per-layer registries (the public seam)
Each core package exports a tiny registry + a public `defineIsland<Layer>(type, facet)` /
`getIsland<Layer>(type)` pair. The registries are plain maps (no classes), populated by explicit
calls (Pin 2 — never import-time side effects). Concretely:
- `model`: `defineIslandModel(type, { applyChange, fieldTouches })`, `getIslandModel(type)`.
- `projection`: `defineIslandProjection(type, { project, liveSlots, corrections? })`,
  `getIslandProjection(type)`.
- `view-dom`: `defineIslandView(type, { render, binding? })`, `getIslandView(type)`.

Core dispatch replaces each `if (islandType === "table") { …table code… }` with
`getIsland<Layer>(r.islandType)?.<facet>(…)`; a missing registration (an unknown island type) falls
back to today's non-table behaviour (e.g. the `￼` placeholder in render, verbatim skip in projection)
— so an unregistered island degrades exactly as a non-table island does now.

### B. The reference module (`islands/table.ts`) — the legibility deliverable
One module, read top to bottom:
- **types:** `TableProps`, `TableChange`, the slot-id helper `cellKey`.
- **structural ops** (`addRow`/…): each a thin `IslandChange` builder; a comment per op naming the
  `props` field it touches, so a reader sees *why concurrent edits converge* (disjoint fields commute;
  same-field LWW by op id) without reading core.
- **`applyChange`** (the `applyTableChange` reducer) registered into the model facet.
- **`project`** (grid build: `liveRowIds × liveColIds`, each cell projected) + **`liveSlots`** +
  **`corrections`** (table has none today — an explicit empty, documented as "the merged-cells cases
  live here when spans land") registered into the projection facet.
- **`render`** (the `ce=false <table>` shell + `ce=true` `data-z-cell` hosts) + **`binding`** (the
  cell editable-interior contract) registered into the view facet.
- **`registerTableIsland(registries)`** — the single explicit call that wires all facets.
- **Pin 1:** imports ONLY the public `defineIsland*` seam + public model/projection/view types —
  never core internals — enforced by a grep gate.

### C. Registration wiring (Pin 2)
`view-dom`'s public entry (`index.ts` / `mount` setup) calls `registerTableIsland(...)` so a normal
`mount` consumer gets tables. Unit tests in `model`/`projection`/`view-dom` that build table docs
call a shared test helper (`registerBuiltinIslandsForTest()`) that invokes `registerTableIsland`.
No module self-registers on import.

### D. Behaviour identity (the gate)
The refactor changes no behaviour. The suite stays green with **no test-assertion changes**; the only
permitted test edits are **import-path updates** where a moved symbol's import path changed (e.g.
`import { tableIsland } from "@zettel/model"` → from the reference module), plus adding the
`registerBuiltinIslandsForTest()` call where a core test now needs the table type registered. A review
that sees a changed *assertion* treats it as a behaviour regression. `projector.ts` and `mount.ts`
dispatch are the invariant-sensitive spots (same care as the createBinding refactor).

## Gates
- **Behaviour-identity:** the entire `model` + `projection` + `view-dom` + `fuzz` unit suite and the
  full real-Chromium e2e suite stay green, with only relocated-import + test-registration edits (no
  assertion changes). This is the primary gate for each refactor task.
- **No `islandType === "table"` (or table symbol) survives in core dispatch:** a grep gate over
  `packages/model/src`, `packages/projection/src`, `packages/view-dom/src` (excluding the reference
  module and tests) finds zero `"table"` string-dispatch and zero import of table structural helpers.
- **Reference-module purity (Pin 1):** a grep gate confirms `islands/table.ts` imports only the
  public `defineIsland*` seam + public types, never a core-internal path.
- **Registration is explicit (Pin 2):** no island type is registered as an import side effect;
  `registerTableIsland` is only ever reached via an explicit call (grep: the reference module has no
  top-level self-register).
- **Unknown-island fallback:** an island whose type is not registered projects/renders exactly as a
  non-table island does today (the `￼` placeholder; no crash) — a unit test with a bogus islandType.
- **Legibility check (the point of the slice):** the verdict includes a read-through of
  `islands/table.ts` confirming its ops (with field-touch comments), projection, render, and binding
  are understandable end to end without reading core — and that a reader can see why the structural
  ops converge.

## Success criteria / verdict
Core packages contain no table-specific code — tables are a single, readable reference module
registered through a three-facet `defineIsland` seam, behaviour byte-identical (whole suite green,
only relocated-import edits). The verdict confirms: the grep gates (no `"table"` in core dispatch;
reference-module public-seam purity; explicit registration); the unknown-island fallback; and the
legibility read-through (a userland dev could read `table.ts` and understand the whole extension,
including *why* it converges). It names the scheduled follow-ups (the `figure` second type + seam
freeze + `@zettel/island-table` extraction; spans corrections; the structural-commands surface;
editor island serialization).

## Deferrals
Second type (`figure`) + freeze + package extraction → next slice (mechanical move once frozen).
Merged-cells/spans corrections → paper-only (ADR 004). Structural-commands surface + island-op undo
barrier → separate slice. Editor island serialization → separate.
