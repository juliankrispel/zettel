/// <reference lib="dom" />
// Stable contract: island packages depend on this shape.
//
// The VIEW of an island type: how a projected IslandNode becomes its DOM shell
// (a table's `<table>`). A view declares each editable region (a table's cells) with
// `ctx.slot` while it draws, which paints the slot's blocks into it; the mount binds what was declared.
// After drawing, the view's own handlers change the island's declared attributes with `ctx.setAttr`.
//
// This is the CORE view seam — it stays in `@zettel/view-dom` and ships as the frozen
// public `@zettel/view-dom/island-view` subpath (see view-dom's package.json `exports`).
// The extracted island packages (`@zettel/island-table`, `@zettel/island-figure`) import
// `Island`/`IslandView`/`IslandRenderCtx` FROM that subpath — deliberately NOT the DOM-heavy
// `@zettel/view-dom` barrel, so pulling an island package into a DOM-less upstream program
// (model/projection/fuzz) via `@zettel/test-islands` never drags in `mount`/`render`. This
// file carries the `dom` lib reference so it (and any consumer pulled upstream) type-checks
// in those DOM-less `tsc` programs.
import type { Allocator, Doc, InlineObjectDef, IslandDef, IslandRun, MarkDef, PositionId } from "@zettel/model";
import type { IslandNode } from "@zettel/projection";

// What a view's `render` needs to build its DOM shell WITHOUT importing a render.ts
// internal (Pin 1 — the reference module never escapes its package): the `data-z` key
// format, `slot`, through which core paints a slot's blocks, `blocks`, and `setAttr`, handed in
// by render.ts (the sole caller).
export interface IslandRenderCtx {
  readonly zid: (id: PositionId) => string; // the `data-z` key format (peer:counter)
  /** Paints slot `key` into `el`, replacing its children. By default `el` also becomes the slot's
   *  editable region. `{ editable: false }` only paints: no region is recorded and `el` is marked
   *  non-editable. Call during `render`; a later call is ignored. A slot the node does not carry
   *  paints nothing. `el` is an element inside the one `render` returns, never that element itself:
   *  the returned element is always made non-editable. Core paints at draw time only: under a mount
   *  the region's binding keeps it current; without a mount (`render`, `renderInert`, bare
   *  `reconcile`) a reused island's painted regions are not repainted. */
  readonly slot: (key: string, el: HTMLElement, opts?: { readonly editable?: boolean }) => void;
  /** The ids of slot `key`'s live blocks, in document order; [] for a slot that is not stored.
   *  The island's element is rebuilt when an answer this returned would now be different. Call
   *  during `render`; a later call answers []. */
  readonly blocks: (key: string) => readonly PositionId[];
  /** Changes one declared attribute of this island: one local change, one undo step. Call it after
   *  `render` has returned, from the view's own handlers; a call while drawing throws. Throws for a
   *  name the island's definition does not declare. Does nothing where there is no mount to change
   *  (`render`, `renderInert`, bare `reconcile`), and nothing once this element has left the
   *  mount (rebuilt, or the island deleted). Inside another change it runs after that change. */
  readonly setAttr: (name: string, value: string | number | boolean) => void;
}

export type IslandView = (node: IslandNode, ctx: IslandRenderCtx) => HTMLElement; // the DOM shell

// What an island package exports and a host lists in `views` for `mount`, `render`, `renderInert`
// or `reconcile`: the definition a schema declares and the view that draws it, found by the
// definition's name. An island type with no listed view is drawn as the one-character `￼`
// placeholder, silently. `mount` refuses a listed island its schema does not declare.
export interface Island {
  readonly definition: IslandDef;
  readonly view: IslandView;
  /** Asked by paste, in list order, for each pasted element at block level. Return null to pass,
   *  or a function that builds the island; only the builder may allocate. */
  readonly fromHtml?: (el: HTMLElement) => ((ctx: PasteCtx) => IslandRun) | null;
}

// A mark's view: the element that wraps text carrying the mark. A mark that declares a value is
// handed it, once per element shared by adjacent runs carrying that value; one that declares none
// is handed `true`, once per run. The view returns an empty element; core puts the text inside.
// A mark that declares none is drawn where its value is `true`; one that declares a value, where the
// value fits that type and is not the empty string.
export interface Mark {
  readonly definition: MarkDef;
  readonly view: (value: unknown) => HTMLElement;
}

// An inline object's view: its element, given the object's props. Core makes the element
// non-editable and counts it as one position. Null draws the one-character `￼` placeholder.
export interface InlineObject {
  readonly definition: InlineObjectDef;
  readonly view: (props: Readonly<Record<string, unknown>>) => HTMLElement | null;
}

// One entry of the `views` list, told apart by `definition.kind`.
export type View = Island | Mark | InlineObject;

// What paste hands `fromHtml`: the allocator for the run's ids, and `slot`, which reads pasted
// nodes into a slot document by paste's own rules, asking the same islands.
export interface PasteCtx {
  readonly alloc: Allocator;
  slot(nodes: Iterable<Node>): Doc;
}
