# Island registry verdict — table is a readable reference module behind a three-facet seam

- **Status:** Written for human sign-off (Julian) — the island-registry exit deliverable (Task 5).
- **Date:** 2026-07-23.
- **Scope:** `@zettel/model` + `@zettel/projection` + `@zettel/view-dom` (three per-layer `defineIsland`
  registries + dispatch), `view-dom/src/islands/table.ts` (the table reference module), a tests-only
  `@zettel/test-islands` package, a compile-only figure paper-check, and `scripts/island-gates.sh`.
  Measured: **610 unit tests passed (6 skipped); 40 Playwright scenarios in real Chromium**; `tsc -b`
  clean; `bash scripts/island-gates.sh` exit 0 (both grep gates empty). **A behaviour-preserving
  refactor — no runtime behaviour changed.**
- **Basis:** [ADR 004](decisions/004-island-op-registry.md) (the island op registry, extended here to
  cover render + binding); the DX-legibility bar Julian set: *a userland developer must be able to read
  the table extension top-to-bottom and understand it.*

## What shipped

Tables were welded into the core — `islandType === "table"` string-dispatched in `projection/segment.ts`,
`projector.ts`, `repairs.ts`, and `view-dom/render.ts` + `mount.ts`, with table-specific structural code
in `model/islands.ts`. This slice **cut the seam**: each core package now dispatches through a registry
keyed by `islandType`, and **table is the first registrant — one readable reference module**.

- **Three per-layer registries** (`defineIslandModel` / `defineIslandProjection` / `defineIslandView`),
  each a plain map with a `getIsland<Layer>` reader and an "UNSTABLE until the figure slice" note. Every
  `if (islandType === "table")` became `getIsland<Layer>(type)?.<facet>(…)`, and an unregistered island
  degrades exactly as a non-table island did (projection skips it / render emits the `￼` placeholder /
  a structural `op:"island"` on it is a no-op) — never a crash.
- **The reference module** `view-dom/src/islands/table.ts` collocates table's facets: `TableProps`, the
  structural ops, the convergent `applyChange` reducer, the projection `project`/`liveSlots`, and the
  view `render` + facet-owned host discovery. Registered by **one explicit `registerTableIsland()` call**
  (Pin 2 — no import side effect).
- **`@zettel/test-islands`** — an emit-less, out-of-build-graph tests-only package — re-exports the
  registration helper + the table constructors so upstream `model`/`projection` tests avoid importing
  `view-dom` directly, isolating the (benign, source-resolved) dev-cycle to one clearly-labelled place.

## Core is table-free (the primary gate)

`scripts/island-gates.sh` (green) proves it: **zero** `"table"` string-dispatch, `data-z-cell`, or table
symbol (`cellKey`/`liveRowIds`/`applyTableChange`/`TableChange`/`TableProps`/`tableIsland`/…) survives in
`model`/`projection`/`view-dom` core dispatch (outside `islands/**` + tests). Host discovery — the
last cell-flavoured convention hiding in core — became a **facet**: `binding.enumerateHosts` owns the
`data-z-cell` selector + parse inside the reference module, and core `mount` only "asks the view facet",
keying bindings by a generic `pathKey(slotPath)` that is byte-identical to the old `data-z-cell` value.

## Behaviour byte-identical (the discipline)

Every one of the four refactor tasks held the hard gate: the whole suite green with **no assertion
changes** — the only permitted test edits were relocated imports (moved symbols now from
`@zettel/test-islands`) and added `registerBuiltinIslandsForTest()` calls. The final whole-branch review
(opus) spot-checked ~15 test hunks across all four layers and confirmed zero assertion changes, and
traced each dispatch site to byte-identical output: `op:"island"` apply, the grid `project`/`liveSlots`,
`render`'s `<table>` DOM, and — the highest-risk integration — `mount.ts`'s host discovery (the
`cellHostEls` Set for `isForeign` is equivalent to the old attribute-ancestor walk; populated before any
user event can fire, so no misroute window). The editable-tables cross-host editing/undo from the prior
slice is untouched.

## The figure paper-check — the seam is not table-shaped (the cheap insurance)

Per the "validate against a second type before freezing" discipline, a **compile-only**
`figure.papertest.ts` registers a *hypothetical* `figure` island (a `media` slot + an editable `caption`
slot — NO grid, NO structural ops) against the real facet interfaces. It **compiled with no widening
needed**: `IslandNode` already admits a non-grid slots-only node, and `binding.enumerateHosts` is already
the generic `{host, slotPath}` shape — proving the seam was designed general, not table-shaped. Its
**non-vacuity was mutation-proven** by the task reviewer: making `IslandNode.grid` required, or adding a
required `cellKey` to `IslandStep`, each makes the paper-check *fail to compile* — so a future narrowing
of the seam to a table shape would be caught. No `as any`/`ts-ignore`.

## The legibility bar — an honest read-through

The point of the slice was that a userland developer can read `table.ts` and understand the whole
extension. Read top-to-bottom (214 lines), it is: the `props` shape → the four structural ops, **each
commenting the `props` field it writes** (so a reader sees *why* concurrent edits converge — disjoint
fields commute, same-field edits converge by the reducer) → the convergent `applyChange` reducer
(insert = deterministic ordered splice; remove = tombstone, idempotent + order-independent) → the slot
helpers → the projection facet (build the `grid`) → the view facet (`<table>` shell + host discovery) →
one explicit `registerTableIsland()` that wires all three. Convergence is legible from the code, not
folded into core. **Assessment: the bar is met** — the extension is understandable without reading core.
The one honest blemish is the `props as unknown as TableProps` casts at the core→facet boundary (core
keeps `props` an opaque `Record<string, unknown>`); it is a small readability wart, not a leak, and would
tidy when a typed-props facet API is designed.

## Findings named

The final whole-branch review returned **MERGE-READY, no blocking items.** Five findings, all ruled
acceptable-with-disclosure, each with an assigned follow-up:
- **[Minor] `model/tsconfig.json` `types:[]→["node"]`** — a dev-cycle type-env widening (the reference
  module's `@zettel/projection` barrel import pulls `projector.ts`'s Node-guarded perf code into model's
  *test* compile). The reviewer grepped model's production source for node-globals — **zero** — so it
  masks no actual leak; matches existing fuzz/view-dom/editor precedent. Cleaner fix: a `@zettel/projection`
  subpath export.
- **[Minor] `view-dom/src/index.ts` widened to `export *`** from the reference module — surfaces
  `applyTableChange`/`cellAt`/`tableCells` through view-dom's public barrel. The seam is explicitly
  UNSTABLE this slice; cleaned when `@zettel/island-table` is extracted.
- **[INFO] `/// <reference lib="dom" />`** on the reference module (compiles it in the DOM-less test
  programs; closures-only, no register-time DOM); **nested-table host discovery** is top-level-only now
  (nested tables unsupported this slice — no supported-case regression); **the projection `corrections`
  facet is registered but unwired** (a genuine no-op — table corrections are `[]`; real only when spans
  land).

## Deferrals (each scheduled)

- **The `figure` second type BUILT + rendered, the seam FROZEN, and `@zettel/island-table` EXTRACTED**
  → the next slice (a mechanical file-move once frozen). **Carried debt assigned there:** rename
  `data-z-cell` → generic `data-z-slot` (its grep list must include it); tidy the `export *` barrel; wire
  the projection `corrections` facet.
- **Merged-cells / spans corrections** (deleted anchor, non-rectangular) → paper-only in ADR 004; and
  correction policy is versioned format semantics, permanent once shipped.
- **A structural-commands surface** (`insertTable`/add-remove row-col on `MountHandle`; lifting the
  `island`-op undo barrier) → separate slice.
- **`@zettel/editor` island serialization** (still throws on island runs) → separate.

## Bottom line

The `defineIsland` seam is cut: core packages are table-free, table is one readable reference module
behind a three-facet registry, and a mutation-proven compile-only figure paper-check confirms the seam is
not table-shaped before it sets. Behaviour is byte-identical — every dispatch site traced equivalent
including the high-risk `mount.ts` host discovery, across 610 unit tests and 40 real-Chromium scenarios,
tsc clean, both grep gates empty, with **no assertion changed anywhere**. The core/userland split the DX
brief promised now exists in shape; the figure slice freezes it and moves table to `@zettel/island-table`
as a genuine standalone package.
