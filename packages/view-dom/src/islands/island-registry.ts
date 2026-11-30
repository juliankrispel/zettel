/// <reference lib="dom" />
// Stable contract: island packages depend on this shape.
//
// The VIEW facet of an island type: how a projected IslandNode becomes its DOM shell
// (a table's `<table>`), and — for an island with nested editing hosts (a table's cells)
// — how to DISCOVER those hosts from the built element. Host discovery is a FACET, not a
// core mount convention: the facet OWNS its host attribute (table: `data-z-slot`) and how
// to turn a host into a slot `Path`. Core `mount` only ever asks the facet — it never
// queries `data-z-slot` itself.
//
// This is the CORE view seam — it stays in `@zettel/view-dom` and ships as the frozen
// public `@zettel/view-dom/island-registry` subpath (see view-dom's package.json `exports`).
// The extracted island packages (`@zettel/island-table`, `@zettel/island-figure`) import
// `defineIslandView`/`IslandRenderCtx` FROM that subpath — deliberately NOT the DOM-heavy
// `@zettel/view-dom` barrel, so pulling an island package into a DOM-less upstream program
// (model/projection/fuzz) via `@zettel/test-islands` never drags in `mount`/`render`. This
// file carries the `dom` lib reference so it (and any consumer pulled upstream) type-checks
// in those DOM-less `tsc` programs.
import type { PositionId, Path } from "@zettel/model";
import type { IslandNode, ChildNode } from "@zettel/projection";
import type { OffsetMap } from "../render.js";

// What a view facet's `render` needs to build its DOM shell WITHOUT importing a render.ts
// internal (Pin 1 — the reference module never escapes its package): the block→DOM
// renderer and the `data-z` key format, plus a throwaway per-cell OffsetMap factory, all
// handed in by render.ts (the sole caller). `newOffsetMap` returns a fresh map the root
// never merges — a cell interior is one opaque inline position in the root's offset space.
export interface IslandRenderCtx {
  readonly zid: (id: PositionId) => string; // the `data-z` key format (peer:counter)
  // One projected child subtree → DOM. Accepts a SHADOW as well as a block: an island
  // slot holds a full Doc, so a slot can carry the same containment damage a root doc
  // can, and must be repaired by the same reading.
  readonly renderBlock: (b: ChildNode, map: OffsetMap) => HTMLElement;
  readonly newOffsetMap: () => OffsetMap; // a fresh throwaway per-cell OffsetMap
}

export interface IslandViewFacet {
  readonly render: (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement; // the DOM shell; emits its own host attrs
  readonly binding?: {
    // Host discovery is a FACET, not a core convention: the facet knows its own host
    // attribute (table: data-z-slot) and how to turn a host into a slot Path. Core mount
    // only ever asks the facet — it never queries data-z-slot.
    readonly enumerateHosts: (islandEl: HTMLElement, islandId: PositionId) => { host: HTMLElement; slotPath: Path }[];
  };
}

// The views a caller hands to `mount`, `render`, `renderInert` or `reconcile`, keyed by island type.
export type IslandViews = Readonly<Record<string, IslandViewFacet>>;

const views = new Map<string, IslandViewFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandView = (type: string, facet: IslandViewFacet): void => { views.set(type, facet); };
export const getIslandView = (type: string): IslandViewFacet | undefined => views.get(type);
