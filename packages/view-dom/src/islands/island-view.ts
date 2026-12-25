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
// `view` and the entry types FROM that subpath — deliberately NOT the DOM-heavy
// `@zettel/view-dom` barrel, so pulling an island package into a DOM-less upstream program
// (model/projection/fuzz) via `@zettel/test-islands` never drags in `mount`/`render`. This
// file carries the `dom` lib reference so it (and any consumer pulled upstream) type-checks
// in those DOM-less `tsc` programs.
import type { Allocator, AttrTypes, AttrValue, AttrValues, BlockDef, Doc, InlineObjectDef, IslandDef, IslandRun, MarkDef, PositionId } from "@zettel/model";
import type { IslandNode } from "@zettel/projection";

// Each entry's view is typed by what its definition declares (`A`, `P`, `V`); the default type
// arguments hold any entry of the kind, so one `View[]` holds them all.

/** What an island's view is handed beside the island: `slot` to paint a slot's blocks into an
 *  element, `blocks` to read a slot's block ids, `setAttr` to change the island's attributes from
 *  the view's own handlers, and whether it is drawn for an editor. */
export interface IslandRenderCtx<A extends AttrTypes = AttrTypes> {
  /** The key a drawn element names `id` by in its `data-z` attribute (`peer:counter`). */
  readonly zid: (id: PositionId) => string; // the `data-z` key format (peer:counter)
  /** Paints slot `key` into `el`, replacing its children, and returns the element to place. By
   *  default it also becomes the slot's editable region. `{ editable: false }` only paints: no
   *  region is recorded and the element is marked non-editable. Call during `render`; a later call
   *  is ignored. A slot the node does not carry paints nothing. Place what it returns, inside the
   *  element `render` returns, never that element itself: the returned element is always made
   *  non-editable. When the island is drawn again and an editable region's slot document is
   *  unchanged, `slot` returns the element it painted last time instead of painting `el`, if `el`
   *  has the same tag and attributes that one had when passed: so set them before the call, and add
   *  listeners and children around the element rather than on it. Placing `el` instead throws. Core paints at
   *  draw time only: under a mount the region's binding keeps it current; without a mount
   *  (`render`, `renderInert`, bare `reconcile`) a reused island's painted regions are not
   *  repainted. */
  readonly slot: (key: string, el: HTMLElement, opts?: { readonly editable?: boolean }) => HTMLElement;
  /** The ids of slot `key`'s live blocks, in document order; [] for a slot that is not stored.
   *  The island's element is rebuilt when an answer this returned would now be different. Call
   *  during `render`; a later call answers []. */
  readonly blocks: (key: string) => readonly PositionId[];
  /** Changes one declared attribute of this island: one local change, one undo step. Call it after
   *  `render` has returned, from the view's own handlers; a call while drawing throws. Throws for a
   *  name the island's definition does not declare. Does nothing where there is no mount to change
   *  (`render`, `renderInert`, bare `reconcile`), and nothing once this element has left the
   *  mount (rebuilt, or the island deleted). Inside another change it runs after that change. */
  readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void;
  /** True when drawn for an editor; false when drawn as output (`toHtml`): draw the content only,
   *  with no controls, listeners, network requests or editing-only attributes. */
  readonly editable: boolean;
}

/** What an island package exports and a host lists in `views` for `mount`, `render`, `renderInert`
 *  or `reconcile`: the definition a schema declares and the view that draws it, found by the
 *  definition's name. The view returns the DOM shell, given the node with the attributes and props
 *  its definition declares, each where its value fits. An island type with no listed view is drawn
 *  as the one-character `￼` placeholder, silently. `mount` refuses a listed island its schema does
 *  not declare. */
export interface Island<A extends AttrTypes = AttrTypes, P extends AttrTypes = AttrTypes> {
  /** The island type it draws. */
  readonly definition: IslandDef<A, P>;
  /** Draws the island: its element, given the node with its attributes and props typed by
   *  `definition`. */
  view(node: Omit<IslandNode, "attrs" | "props"> & { readonly attrs: AttrValues<A>; readonly props: AttrValues<P> }, ctx: IslandRenderCtx<A>): HTMLElement;
  /** Asked by paste, in list order, for each pasted element at block level. Return null to pass,
   *  or a function that builds the island; only the builder may allocate. */
  readonly fromHtml?: (el: HTMLElement) => ((ctx: PasteCtx) => IslandRun) | null;
}
/** An island's draw function, as `view` takes it for an island definition. */
export type IslandView<A extends AttrTypes = AttrTypes, P extends AttrTypes = AttrTypes> = Island<A, P>["view"];

/** A mark's view: the element that wraps text carrying the mark. A mark that declares a value is
 *  handed it, once per element shared by adjacent runs carrying that value; one that declares none
 *  is handed `true`, once per run. The view returns an empty element; core puts the text inside.
 *  A mark that declares none is drawn where its value is `true`; one that declares a value, where the
 *  value fits that type and is not the empty string. */
export interface Mark<V extends MarkDef["value"] = MarkDef["value"]> {
  /** The mark it draws. */
  readonly definition: MarkDef<V>;
  /** The empty element that wraps text carrying the mark, given its value. */
  view(value: V extends undefined ? true : AttrValue<Exclude<V, undefined>>): HTMLElement;
  /** Asked by paste for each pasted inline element, as every listed mark is: `true`, or a value
   *  that fits and is not "", puts the mark on the element's text. */
  readonly fromHtml?: (el: HTMLElement) => V extends undefined ? boolean : AttrValue<Exclude<V, undefined>> | null;
}

/** An inline object's view: its element, given the props its definition declares that the object
 *  carries with a value that fits. Core makes the element non-editable and counts it as one
 *  position. Null draws the one-character `￼` placeholder. */
export interface InlineObject<P extends AttrTypes = AttrTypes> {
  /** The inline object type it draws. */
  readonly definition: InlineObjectDef<P>;
  /** The object's element, given its props typed by `definition`; null for the placeholder. */
  view(props: AttrValues<P>): HTMLElement | null;
}

/** What a block view is handed beside its attributes. */
export interface BlockCtx<A extends AttrTypes = AttrTypes> {
  /** Changes one attribute of this block as one undoable change. Same contract as an island's
   *  `setAttr`: throws for an undeclared name, a value of the wrong type, or a call while the view
   *  is drawing; does nothing where there is no mount (`render`, `renderInert`, bare `reconcile`)
   *  and nothing once this element has left the mount. Inside another change it runs after it. */
  readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void;
  /** Names the element inside the view's output that holds the block's own text. Not called: the
   *  text goes directly in the returned element. Child blocks always go in the returned element.
   *  Called, the block keeps a line of its own for its text even when it is empty and child
   *  blocks follow, so a caret at its start stays in the block rather than its first child.
   *  `before`, a node the view put directly in `el`, is where the text goes: the view's nodes before
   *  it come first, it and those after it follow. Without it the text follows all of them. */
  readonly text: (el: HTMLElement, opts?: { readonly before?: Node }) => void;
  /** As an island's `editable`: false when drawn as output, with no controls or listeners. */
  readonly editable: boolean;
}

/** A block's view: the block's element, given the attributes its definition declares that the block
 *  carries with a value that fits. Whatever the view puts inside the element is the view's: core never
 *  reads it as text, moves or removes it, and puts the block's text and child blocks after it, or
 *  the text before the node `ctx.text` names as `before`. A block
 *  with no listed view, or listed as `{ definition }` alone, is a `<div data-block-type="…">`. Core
 *  calls the view again, and replaces the element, only when the block's type or those attributes change. */
export interface Block<A extends AttrTypes = AttrTypes> {
  /** The block type it draws. */
  readonly definition: BlockDef<A>;
  /** The block's element, given its attributes typed by `definition`; a `<div>` when omitted. */
  view?(attrs: AttrValues<A>, ctx: BlockCtx<A>): HTMLElement;
  /** Asked by paste, in list order after the islands, for each pasted element at block level.
   *  Null passes; an answer makes the element this block, with each attribute whose value fits
   *  what the definition declares (the rest are dropped). */
  readonly fromHtml?: (el: HTMLElement) => { readonly [K in keyof A]?: string | number | boolean | undefined } | null;
}

/** One entry of the `views` list, told apart by `definition.kind`. */
export type View = Block | Mark | InlineObject | Island;

/** A block's entry for `views`: `draw` gets the attributes `definition` declares, typed by it, and
 *  `more.fromHtml` reads the block back from pasted HTML. */
export function view<A extends AttrTypes>(definition: BlockDef<A>, draw: (attrs: AttrValues<A>, ctx: BlockCtx<A>) => HTMLElement, more?: Pick<Block<A>, "fromHtml">): Block<A>;
/** A mark's entry for `views`: `draw` gets the mark's value, typed by `definition` (`true` for a
 *  mark that declares none), and `more.fromHtml` reads the mark back from pasted HTML. */
export function view<V extends MarkDef["value"]>(definition: MarkDef<V>, draw: Mark<V>["view"], more?: Pick<Mark<V>, "fromHtml">): Mark<V>;
/** An inline object's entry for `views`: `draw` gets the props `definition` declares, typed by it. */
export function view<P extends AttrTypes>(definition: InlineObjectDef<P>, draw: InlineObject<P>["view"]): InlineObject<P>;
/** An island's entry for `views`: `draw` gets the island, its attributes and props typed by
 *  `definition`, and `more.fromHtml` builds the island from pasted HTML. */
export function view<A extends AttrTypes, P extends AttrTypes>(definition: IslandDef<A, P>, draw: Island<A, P>["view"], more?: Pick<Island<A, P>, "fromHtml">): Island<A, P>;
export function view(definition: View["definition"], draw: NonNullable<View["view"]>, more?: object): View {
  return { definition, view: draw, ...more } as View;
}

/** What paste hands `fromHtml`: the allocator for the run's ids, and `slot`, which reads pasted
 *  nodes into a slot document by paste's own rules, asking the same islands. */
export interface PasteCtx {
  /** Mints the ids of the run being built. */
  readonly alloc: Allocator;
  /** A slot document read from pasted `nodes`, by paste's own rules, asking the same islands. */
  slot(nodes: Iterable<Node>): Doc;
}
