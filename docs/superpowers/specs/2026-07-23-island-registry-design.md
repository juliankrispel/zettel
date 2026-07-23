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
- **The figure PAPER-CHECK (compile-only, this slice — the cheap seam-shape insurance).** A
  `packages/view-dom/src/islands/figure.papertest.ts` that writes the *hypothetical* `figure` island
  registration — `defineIslandModel/Projection/View("figure", …)` per ADR 004's paper design (a
  `media` slot + an editable `caption` slot; NO structural ops; NO grid) — and is **typechecked, never
  run or rendered**. It exists solely to prove the seam types are open, not table-shaped, while the
  seam is still wet. It stresses exactly the two places table-shape hides: **(1) `project(island)`'s
  return type** — must admit a non-grid projected node (media + caption slots), so it cannot be a
  closed union whose only island variant is grid-shaped; **(2) the `binding` contract** — must be
  generic "slot host → binding", not cell-flavoured. If `figure.papertest.ts` fails to typecheck, the
  seam is table-shaped and must be widened before merge. (The *built, rendered* figure — its real
  project/render/e2e — is still the next slice.)
- **A tests-only workspace package `@zettel/test-islands`** (emit-less; a dev-dependency of `model`,
  `projection`, `view-dom`): it imports the reference module and re-exports `registerBuiltinIslandsForTest()`
  + the table constructors (`tableIsland`/`cellKey`/…) that core tests need. This resolves the
  dev-time package cycle (see Architecture E). Emit-less so it stays out of the build/project-reference
  graph — it is a *test-graph* node only.

**Out (deferred, each with a reason):**
- **A second island type (`figure` = media slot + editable caption slot) actually BUILT + rendered,
  freezing the seam syntax, and extracting `@zettel/island-table`** → the next slice (per the "2 now,
  1 later" decision; ADR 004's "validate against a second type before freezing"). This slice ships
  only figure's *compile-only* paper-check (above), not its runtime. Extraction is then a mechanical
  file-move. **Known table-shape debt handed to that slice:** the `data-z-cell` attribute name (see
  §A "host discovery") — a cell-flavoured convention that stays this slice (behaviour/e2e-locked) and
  gets renamed to a generic `data-z-slot` there; the figure slice's grep list MUST include `data-z-cell`.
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

**Host discovery is a facet, not a core convention (review #2).** `mount.ts`'s cell-binding
lifecycle today queries `rootEl.querySelectorAll("[data-z-cell]")` — a *cell-flavoured* convention
baked into core that a `"table"` grep can't see. Under the seam, the **view facet owns host
discovery**: the `binding` contract declares how to enumerate its editable hosts and build each
host's slot `Path` (e.g. `binding.enumerateHosts(islandEl): { host, slotPath }[]`), and core `mount`
knows only "ask the view facet of this island type." So the `data-z-cell` string is **emitted by
table's `render` facet and queried by table's `binding` facet — inside the reference module only**;
core `mount` contains zero `data-z-cell`. The attribute *name* stays `data-z-cell` this slice
(behaviour/e2e-selector-locked); it is table-shape *inside the reference module* (fine — that's where
table-shape belongs), and its rename to a generic `data-z-slot` is the named figure-slice debt above.
The `data-z-cell` grep gate therefore runs over core dispatch (must be zero) but explicitly *excludes*
the reference module.

**The seam is UNFROZEN until the figure slice (review #a).** No README, doc, or public-API surface
presents `defineIsland*` as stable this slice; a one-line "unstable — do not consume until the figure
slice freezes it" note sits on each registry export. The seam is internal plumbing until validated
against a second real type.

### B. The reference module (`islands/table.ts`) — the legibility deliverable
One module, read top to bottom:
- **types:** `TableProps`, `TableChange`, the slot-id helper `cellKey`.
- **structural ops** (`addRow`/…): each a thin `IslandChange` builder; a comment per op naming the
  `props` field it touches, so a reader sees *why concurrent edits converge* (disjoint fields commute;
  same-field LWW by op id) without reading core.
- **`applyChange`** (the `applyTableChange` reducer) registered into the model facet.
- **`project`** (grid build: `liveRowIds × liveColIds`, each cell projected) + **`liveSlots`** +
  **`corrections`** (table has none today — an explicit empty, documented as "the merged-cells cases
  live here when spans land; **correction policy is FORMAT SEMANTICS — permanent once shipped,
  versioned with the type**, not an implementation detail to change freely") registered into the
  projection facet.
- **`render`** (the `ce=false <table>` shell + `ce=true` hosts, emitting the `data-z-cell` attribute
  itself) + **`binding`** (the editable-interior contract: enumerate hosts + build each host's slot
  `Path` + attach — this is the generic "slot host → binding" shape the figure paper-check pins)
  registered into the view facet.
- **`registerTableIsland(registries)`** — the single explicit call that wires all facets.
- **Pin 1:** imports ONLY the public `defineIsland*` seam + public model/projection/view types —
  never core internals — enforced by a grep gate that catches BOTH package-path escapes (a deep
  import past a package's public entry) AND **relative escapes (`../` out of `islands/`)** — since
  the module lives inside `view-dom`, the tempting back door is a relative path, not a package import.

### C. Registration wiring (Pin 2) + test topology (review #3)
`view-dom`'s public entry (`index.ts` / `mount` setup) calls `registerTableIsland(...)` so a normal
`mount` consumer gets tables — an explicit call, never an import side effect.

The reference module lives in `view-dom`, but `model`/`projection` unit tests build table docs and so
need the moved constructors + the table registration. A `model` test importing from `view-dom` is a
**dev-time package cycle** (`model → view-dom → projection → model`) — pnpm tolerates it, but TS
project references and some runners do not. **Resolution (named now, not discovered mid-task):** a
tests-only workspace package **`@zettel/test-islands`** — `"private": true`, **emit-less** (no
`composite`/no build output, so it stays out of the project-reference/build graph and lives only in
the *test* graph), a dev-dependency of `model`, `projection`, and `view-dom`. It imports the reference
module and re-exports `registerBuiltinIslandsForTest()` (which calls `registerTableIsland`) plus the
table constructors (`tableIsland`, `cellKey`, …) that core tests use. Core tests import table symbols
and the registration helper from `@zettel/test-islands`, never from `view-dom` directly. (Accepted
fallback if the emit-less package proves heavy: sanctioned relative cross-package imports **in test
files only**, with a lint/tsconfig carve-out — but the package is the primary plan.)

### D. Behaviour identity (the gate)
The refactor changes no behaviour. The suite stays green with **no test-assertion changes**; the only
permitted test edits are **import-path updates** where a moved symbol's import path changed (e.g.
`import { tableIsland } from "@zettel/model"` → from `@zettel/test-islands`), plus adding the
`registerBuiltinIslandsForTest()` call where a core test now needs the table type registered. A review
that sees a changed *assertion* treats it as a behaviour regression. `projector.ts` and `mount.ts`
dispatch are the invariant-sensitive spots (same care as the createBinding refactor).

## Gates
- **Behaviour-identity:** the entire `model` + `projection` + `view-dom` + `fuzz` unit suite and the
  full real-Chromium e2e suite stay green, with only relocated-import + test-registration edits (no
  assertion changes). This is the primary gate for each refactor task.
- **Figure paper-check typechecks (review #1):** `figure.papertest.ts` — the hypothetical `figure`
  registration (media + editable caption, no grid, no structural ops) — compiles under `tsc -b`. If it
  fails to typecheck, the seam is table-shaped (a closed grid-only `project` return, or a cell-flavoured
  `binding`) and must be widened before merge. It is never run/rendered.
- **No `islandType === "table"` (or table symbol, or `data-z-cell`) survives in core dispatch:** a grep
  gate over `packages/model/src`, `packages/projection/src`, `packages/view-dom/src` (excluding the
  reference module `islands/*` and tests) finds zero `"table"` string-dispatch, zero import of table
  structural helpers, and **zero `data-z-cell`** (host discovery is facet-owned — review #2).
- **Reference-module purity (Pin 1):** a grep gate confirms `islands/table.ts` imports only the
  public `defineIsland*` seam + public types — never a core-internal path AND **never a relative `../`
  escape out of `islands/`** (review #b: the module is inside view-dom, so the back door is relative).
- **Registration is explicit (Pin 2):** no island type is registered as an import side effect;
  `registerTableIsland` is only ever reached via an explicit call (grep: the reference module has no
  top-level self-register).
- **Seam unfrozen (review #a):** no README/doc/public-API surface presents `defineIsland*` as stable;
  each registry export carries an "unstable until the figure slice" note.
- **Unknown-island fallback:** an island whose type is not registered projects/renders exactly as a
  non-table island does today (the `￼` placeholder; no crash) — a unit test with a bogus islandType.
- **Legibility check (the point of the slice):** the verdict includes a read-through of
  `islands/table.ts` confirming its ops (with field-touch comments), projection, render, and binding
  are understandable end to end without reading core — and that a reader can see why the structural
  ops converge.

## Success criteria / verdict
Core packages contain no table-specific code — tables are a single, readable reference module
registered through a three-facet `defineIsland` seam, behaviour byte-identical (whole suite green,
only relocated-import edits). The **figure paper-check compiles**, proving the seam is not table-shaped
before it sets. The verdict confirms: the grep gates (no `"table"`/`data-z-cell`/table-symbol in core
dispatch; reference-module public-seam + relative-escape purity; explicit registration; seam-unfrozen
note); the unknown-island fallback; and the legibility read-through (a userland dev could read
`table.ts` and understand the whole extension, including *why* it converges). It names the scheduled
follow-ups and the one carried debt (the `data-z-cell` → `data-z-slot` rename), each assigned.

## Deferrals
Second type (`figure`) actually **built + rendered** + seam freeze + `@zettel/island-table` extraction
→ next slice (this slice ships only figure's compile-only paper-check + the `@zettel/test-islands`
tests package; extraction is a mechanical move once frozen). **Carried debt (assigned to that slice):**
rename `data-z-cell` → generic `data-z-slot`; include it in that slice's grep list. Merged-cells/spans
corrections → paper-only (ADR 004; correction policy is versioned format semantics). Structural-commands
surface + island-op undo barrier → separate slice. Editor island serialization → separate.
