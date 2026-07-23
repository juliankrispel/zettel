# 004 — Island op registry (typed islandType → structural op set)

- **Status:** Accepted — the `defineIsland*` facet seam is frozen (island-freeze-extract slice), validated
  against a second island type (`figure`).
- **Date:** 2026-07-19 (proposed); accepted 2026-07-23.
- **Relates to:** Slice 3 design spec open question ("whether islands need a typed schema registry (islandType → structural op set) vs. the ad-hoc table handling — revisit when a second island type lands"); HANDOVER §5 facet API open question; the [island-registry verdict](../../island-registry-verdict.md) + the [figure-island verdict](../../figure-island-verdict.md) (the three-facet seam, validated against `figure`); the [island-freeze-extract design](../superpowers/specs/2026-07-23-island-freeze-extract-design.md) (this freeze).

## Context

Slice 3c hardcodes the structural op vocabulary to one island type (`TableChange`: add/remove row/column). The spec deferred a general registry until "a second island type lands." The 2026-07-19 design review produced two concrete second data points, both designed on paper without new convergence machinery:

1. **Merged cells (colspan/rowspan) on the table type**: `merges: [{id, anchor, rows: PositionId[], cols: PositionId[]}]` in props; `mergeCells`/`unmergeCells` ops; covered cells listed by id (so concurrent row/col removal composes by id-filtering, like `deleteIds`); overlapping merges resolve LWW by op id; degenerate configurations (deleted anchor, non-rectangular cover) handled by deterministic projection-time corrections; unmerge restores hidden slot content for free (sparse map is never pruned).
2. **Layout containers (page builder)**: `stack`/`grid` islands with `props: {childIds: PositionId[], per-child layout props}` and slots keyed by child id; reorder/resize as structural ops on props; reorder × content-edit commute by field-disjointness (the rowIds pattern generalized).

Both reuse exactly three disciplines — ordered id-lists, identified op values with LWW tiebreak, corrections for weird merge outcomes — and both need to extend the island op vocabulary, which today they cannot.

## Proposed shape (original, 2026-07-19)

An islandType registry, roughly `defineIslandType(type, { ops, corrections, project })`, where:

- each structural op **declares which props fields it touches**, so commutation is by construction (disjoint fields commute; same-field conflicts resolve LWW by op id) and `rebase` stays fully generic — no per-type rebase code, ever;
- correction rules are deterministic, total, projection-time (per the settled corrections model);
- this API is the facet question (§5.10) in miniature: prototype the registry against table + one second type (spans or a stack container) end-to-end **before** freezing any facet surface syntax, per the handover's guidance to prototype against a real extension first.

The prototype (island-registry slice) landed a **three-facet** shape instead of one combined
`defineIslandType`: a separate registry per layer (model / projection / view), each a module-level
`Map<type, Facet>` with its own `defineIsland<Layer>`/`getIsland<Layer>` pair. It was validated against
a second island type (`figure`) before this ADR moved to Accepted. That three-facet shape — not the
single-function sketch above — is the frozen contract below.

## Frozen `defineIsland` contract (Accepted, 2026-07-23)

### (a) The three facet signatures

Each layer registers its own facet, independently, into its own module-level registry:

```ts
// @zettel/model — packages/model/src/island-registry.ts
interface IslandModelFacet {
  readonly applyChange: (island: IslandRun, change: unknown) => IslandRun;
  readonly fieldTouches: Readonly<Record<string, readonly string[]>>; // op-kind -> props fields it writes
}
defineIslandModel(type: string, facet: IslandModelFacet): void;
getIslandModel(type: string): IslandModelFacet | undefined;

// @zettel/projection — packages/projection/src/island-registry.ts
interface IslandProjectionFacet {
  readonly project: (island: IslandRun, projectSlot: (d: Doc) => ProjTree) => IslandNode;
  readonly liveSlots: (island: IslandRun) => { slotId: string; slotDoc: Doc }[];
  readonly corrections: (island: IslandRun) => Repair[];
}
defineIslandProjection(type: string, facet: IslandProjectionFacet): void;
getIslandProjection(type: string): IslandProjectionFacet | undefined;

// @zettel/view-dom — packages/view-dom/src/islands/island-registry.ts (subpath: see (c))
interface IslandRenderCtx {
  readonly zid: (id: PositionId) => string;
  readonly renderBlock: (b: BlockNode, map: OffsetMap) => HTMLElement;
  readonly newOffsetMap: () => OffsetMap;
}
interface IslandViewFacet {
  readonly render: (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement;
  readonly binding?: {
    readonly enumerateHosts: (islandEl: HTMLElement, islandId: PositionId) => { host: HTMLElement; slotPath: Path }[];
  };
}
defineIslandView(type: string, facet: IslandViewFacet): void;
getIslandView(type: string): IslandViewFacet | undefined;
```

`project`'s second argument is a **callback** (`projectSlot`, the layer's own `project`/`projectPure`),
not a direct import — the projection facet never hard-imports a projection internal.
`IslandViewFacet.binding.enumerateHosts` is how a nested-editing island (a table's cells) is
discovered from its built DOM: host discovery is a facet responsibility, not a core `mount`
convention — `mount` only ever asks the facet, never queries a host attribute itself.

### (b) The registration contract

`register<Type>Island(): void` (e.g. `registerTableIsland`, `registerFigureIsland`) is:

- an **explicit call** — never an import side effect. Importing a reference module (`table.ts`,
  `figure.ts`) does not register anything; only calling `register*Island()` does.
- **idempotent** — each layer's `defineIsland*` is a plain `Map.set(type, facet)`; calling
  `register*Island()` twice (e.g. editor default registration + an explicit user call) overwrites the
  same entry with an equivalent facet — a no-op in effect, not an error.
- registered **by default** for the built-in types (`table`, `figure`) by `@zettel/editor`'s
  `createEditor`, with an opt-out (see (d) — the opt-out itself is not frozen).

### (c) Fine print

- **Single-instance requirement.** The registries are MODULE-LEVEL `Map`s — one instance per loaded
  copy of `@zettel/model` / `@zettel/projection` / `@zettel/view-dom`. In this workspace there is
  exactly one copy of each, so it's invisible. Once these publish, a consumer that ends up with two
  copies of a core package (a version-mismatch in `node_modules`) could have `registerTableIsland()`
  write into one copy's registry while `mount` reads the OTHER — islands silently render as the
  unknown-island `￼` placeholder, with **no error anywhere** (the graceful unknown-island fallback
  actively masks the misconfiguration — the React "two Reacts" disease). The mitigation is that island
  packages (`@zettel/island-table`, `@zettel/island-figure`, `@zettel/test-islands`) declare
  `@zettel/model`/`@zettel/projection`/`@zettel/view-dom` as `peerDependencies`, not regular
  `dependencies` — a single shared instance becomes the consumer's responsibility to satisfy, the same
  discipline React itself uses for hooks.
- **Seam asymmetry.** Only the VIEW seam ships behind a subpath export
  (`@zettel/view-dom/island-registry`, resolving to `packages/view-dom/src/islands/island-registry.ts`)
  — because `@zettel/view-dom`'s main barrel (`.`) is DOM-heavy (`mount`/`render`) and importing it from
  a DOM-less upstream `tsc` program (model/projection/fuzz) breaks that program. `@zettel/model` and
  `@zettel/projection` expose their `defineIsland*`/`getIsland*` seams directly from their MAIN
  barrels (`index.ts`) — those barrels are already DOM-less and slim, so no split is needed. There is
  **deliberately no** `@zettel/model/island-registry` or `@zettel/projection/island-registry` subpath;
  the asymmetry is intentional, not an oversight.
- **Byte-cost decision.** `createEditor`'s built-in-registration opt-out
  (`registerBuiltinIslands: false`) is a **behavioural** opt-out, not a bytes one: `@zettel/editor`
  statically imports both `@zettel/island-table` and `@zettel/island-figure`, and the opt-out only
  skips the `register*Island()` *call* — a conditional call does not tree-shake an unconditional
  import, so opting out still ships table+figure code in the bundle. Consumers who need the
  à-la-carte / byte-conscious path build directly on `@zettel/view-dom` (which imports no island type)
  instead of `@zettel/editor`. This is a decided cost, not a bug; a future `@zettel/editor/core` subpath
  (editor without the built-in island imports) is the named escape hatch if bundle size ever demands
  it — out of scope for this freeze.

### (d) What is NOT frozen

`createEditor`'s OPTIONS — including the `registerBuiltinIslands` boolean — are `@zettel/editor` API,
not part of this ADR's frozen surface. That boolean plausibly becomes an `islands: [...]` list once
custom (non-built-in) island types need editor-level wiring; it must not inherit freeze by proximity
to the facet contract above. Only the three facet signatures + the registration contract ((a) and (b))
and their fine print (c) are frozen by this ADR.

## Consequences

- `IslandChange` is generic per-layer via the facet's own `applyChange`; there is no single
  cross-layer `IslandChange` union — each layer's facet owns its own change/op shape.
- Fuzz gains per-type structural generators driven by facet metadata (`fieldTouches` ⇒ which
  convergence properties apply), validated against both `table` and `figure`.
- This freeze is what lets `table` and `figure` become standalone `@zettel/island-table` /
  `@zettel/island-figure` packages (island-freeze-extract slice, subsequent to this ADR flip):
  once the facet contract + registration contract are stable, a third-party island type is "register
  the three facets" — adding a type touches zero core code, whether or not it ships as its own package.
