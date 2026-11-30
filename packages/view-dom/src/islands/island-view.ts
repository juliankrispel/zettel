/// <reference lib="dom" />
// Stable contract: island packages depend on this shape.
//
// The VIEW of an island type: how a projected IslandNode becomes its DOM shell
// (a table's `<table>`). A view declares each editable region (a table's cells) with
// `ctx.slot` while it draws; the mount binds what was declared.
//
// This is the CORE view seam — it stays in `@zettel/view-dom` and ships as the frozen
// public `@zettel/view-dom/island-view` subpath (see view-dom's package.json `exports`).
// The extracted island packages (`@zettel/island-table`, `@zettel/island-figure`) import
// `IslandView`/`IslandRenderCtx` FROM that subpath — deliberately NOT the DOM-heavy
// `@zettel/view-dom` barrel, so pulling an island package into a DOM-less upstream program
// (model/projection/fuzz) via `@zettel/test-islands` never drags in `mount`/`render`. This
// file carries the `dom` lib reference so it (and any consumer pulled upstream) type-checks
// in those DOM-less `tsc` programs.
import type { PositionId } from "@zettel/model";
import type { IslandNode, ChildNode } from "@zettel/projection";
import type { OffsetMap } from "../render.js";

// What a view's `render` needs to build its DOM shell WITHOUT importing a render.ts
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
  /** Declares `el` the editable region of this island's slot `key`. Call during `render`; a later call is ignored.
   *  `el` is an element inside the one `render` returns, never that element itself: the returned
   *  element is always made non-editable. */
  readonly slot: (key: string, el: HTMLElement) => void;
}

export interface IslandView {
  readonly render: (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement; // the DOM shell
}

// The views a caller hands to `mount`, `render`, `renderInert` or `reconcile`, keyed by island type.
// A type absent from the map is drawn as the one-character `￼` placeholder, silently;
// registering an island's model code does not give it a view.
export type IslandViews = Readonly<Record<string, IslandView>>;
