import { canonicalJson, liveBlockIds, serializePositionId, type AttrType, type BlockDef, type IslandDef, type AttrTypes, type AttrValue, type AttrValues, type Doc, type PositionId, type Attrs, type IslandStep, type Path, type Props } from "@zettel/model";
import { attrFits, islandNodeWith, islandSlotDocs, type ProjTree, type BlockNode, type ChildNode, type IslandNode, type ShadowNode } from "@zettel/projection";
import type { Block, InlineObject, Island, IslandRenderCtx, Mark, View } from "./islands/island-view.js";

// The listed views, found once: blocks, islands and inline objects by name, and the marks in list order,
// those that declare a value apart from those that do not (they nest differently, see
// captureInline). `setAttr` is what a view's `ctx.setAttr` hands its block's or island's element to
// once the name is checked: a mount's commit, or nothing. Maps, so a type named `constructor` or
// `toString` finds no view rather than a function. Omitted views are none.
export type SetAttr = (definition: BlockDef | IslandDef, el: HTMLElement, id: PositionId, name: string, value: string | number | boolean) => void;
export interface ViewsByType {
  readonly blocks: ReadonlyMap<string, Block>;
  readonly islands: ReadonlyMap<string, Island>;
  readonly objects: ReadonlyMap<string, (props: Props) => HTMLElement | null>;
  readonly valued: readonly Mark[];
  readonly plain: readonly Mark[];
  readonly setAttr?: SetAttr | undefined;
  readonly editable: boolean;
}
// A value, when it fits the declared type.
const fit = (value: unknown, type: AttrType): AttrValue<AttrType> | undefined =>
  attrFits(value, type) ? value as AttrValue<AttrType> : undefined;
// Of `values`, those a view may be handed: each name `declared` declares, where its value fits.
export const fitting = (values: Readonly<Record<string, unknown>>, declared: AttrTypes): AttrValues<AttrTypes> =>
  Object.fromEntries(Object.entries(declared).flatMap(([name, type]) => {
    const value = fit(values[name], type);
    return value === undefined ? [] : [[name, value] as const];
  }));
export const viewsByType = (views: readonly View[] = [], setAttr?: SetAttr, editable = true): ViewsByType => {
  const blocks = new Map<string, Block>();
  const islands = new Map<string, Island>();
  const objects = new Map<string, (props: Props) => HTMLElement | null>();
  const valued: Mark[] = [];
  const plain: Mark[] = [];
  for (const v of views) {
    switch (v.definition.kind) {
      case "block": blocks.set(v.definition.name, v as Block); break;
      case "island": islands.set(v.definition.name, v as Island); break;
      case "inline-object": {
        const object = v as InlineObject;
        objects.set(object.definition.name, (props) => object.view(fitting(props, object.definition.props)));
        break;
      }
      case "mark": (v.definition.value === undefined ? plain : valued).push(v as Mark); break;
    }
  }
  return { blocks, islands, objects, valued, plain, setAttr, editable };
};

// A view's `ctx.setAttr`: checks the name and value against what `definition` declares, refuses
// while the view draws (`drawn.done` is set once it has returned), then hands the element it
// returned to `byType.setAttr`.
interface Drawn { done: boolean; el?: HTMLElement }
const setAttrOf = (byType: ViewsByType, definition: BlockDef | IslandDef, id: PositionId | undefined, drawn: Drawn) =>
  (attr: string, value: AttrValue<AttrType>): void => {
    const { kind, name, attrs } = definition;
    if (!Object.hasOwn(attrs, attr)) throw new Error(`setAttr: ${kind} "${name}" declares no attribute "${attr}"`);
    if (!attrFits(value, attrs[attr]!)) throw new Error(`setAttr: ${kind} "${name}" attribute "${attr}" takes ${JSON.stringify(attrs[attr])}`);
    if (!drawn.done) throw new Error("setAttr: called while drawing");
    if (drawn.el !== undefined && id !== undefined) byType.setAttr?.(definition, drawn.el, id, attr, value);
  };

// A block's element: its listed view's, or a `<div data-block-type>` when it has none. What it was
// drawn from, its type and the fitting attributes, is kept against it: reconcile keeps the element
// while that holds (`drawnFrom`). Every node the view put inside it is the view's (`viewOwned`),
// except the text host `ctx.text` named and that host's ancestors; the host is kept against the
// element (`hostOf`). A host a view named is kept in `namedHosts`.
const drawnAs = new WeakMap<HTMLElement, string>();
const textHosts = new WeakMap<HTMLElement, HTMLElement>();
const namedHosts = new WeakSet<HTMLElement>();
// The view's node a host's text goes before (`ctx.text`'s `before`).
const textBefore = new WeakMap<HTMLElement, Node>();
export const viewOwned = new WeakSet<Node>();
export const hostOf = (el: HTMLElement): HTMLElement => textHosts.get(el) ?? el;

// A node's children, walked, never read from `childNodes` or `children`: in jsdom that read caches a
// live list on the node, and every later insert or removal under it rebuilds the whole list, so one
// read of the root's or a long list's children made a paste of n lines into it cost O(n) a line.
// The DOM's `ChildNode`: the bare name in this file is `@zettel/projection`'s.
export const kidsOf = (node: Node): globalThis.ChildNode[] => {
  const out: globalThis.ChildNode[] = [];
  for (let c = node.firstChild; c !== null; c = c.nextSibling) out.push(c);
  return out;
};
// A node's element children, walked for the same reason; in place of `children`.
export const elementsOf = (node: ParentNode): Element[] => {
  const out: Element[] = [];
  for (let c = node.firstElementChild; c !== null; c = c.nextElementSibling) out.push(c);
  return out;
};
const keyOf = (blockType: string, attrs: Readonly<Record<string, unknown>> | undefined, byType: ViewsByType): string =>
  blockType + canonicalJson(fitting(attrs ?? {}, byType.blocks.get(blockType)?.definition.attrs ?? {}));
export const drawnFrom = (el: HTMLElement, blockType: string, attrs: Readonly<Record<string, unknown>> | undefined, byType: ViewsByType): boolean =>
  drawnAs.get(el) === keyOf(blockType, attrs, byType);
export const blockElement = (blockType: string, attrs: Readonly<Record<string, unknown>> | undefined, id: PositionId | undefined, byType: ViewsByType): HTMLElement => {
  const entry = byType.blocks.get(blockType);
  let el: HTMLElement;
  if (entry?.view === undefined) {
    el = document.createElement("div");
    el.setAttribute("data-block-type", blockType);
  } else {
    const drawn: Drawn & { host?: HTMLElement; before?: Node | undefined } = { done: false };
    try {
      el = entry.view(fitting(attrs ?? {}, entry.definition.attrs), {
        setAttr: setAttrOf(byType, entry.definition, id, drawn),
        text: (host, opts) => { if (!drawn.done) { drawn.host = host; drawn.before = opts?.before; } },
        editable: byType.editable,
      });
    } finally {
      drawn.done = true;
    }
    if (drawnAs.has(el)) throw new Error(`block view "${blockType}" returned an element it returned before`);
    drawn.el = el;
    const host = drawn.host ?? el;
    if (!el.contains(host)) throw new Error(`block view "${blockType}": ctx.text takes an element inside the one it returns`);
    if (drawn.before !== undefined) {
      if (drawn.before.parentNode !== host) throw new Error(`block view "${blockType}": ctx.text's before is a node the view put directly in the text host`);
      textBefore.set(host, drawn.before);
    }
    textHosts.set(el, host);
    if (drawn.host !== undefined) {
      namedHosts.add(host);
      if (byType.editable && drawn.host !== el) drawn.host.setAttribute("data-z-text", "true");
    }
    const walker = document.createTreeWalker(el);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) if (!n.contains(host)) viewOwned.add(n);
  }
  drawnAs.set(el, keyOf(blockType, attrs, byType));
  return el;
};

// A mark view's element is empty: core puts the text inside it.
const markElement = (mark: Mark, value: AttrValue<AttrType>): HTMLElement => {
  const el = mark.view(value);
  if (el.hasChildNodes()) throw new Error(`mark view "${mark.definition.name}" must return an empty element`);
  return el;
};

// The slot each element `ctx.slot` painted holds. `slotPath` walks up from an island's element to
// `root`, outermost slot first: the island's path; undefined once the element is not under `root`.
const slotSteps = new WeakMap<Element, IslandStep>();
export const slotPath = (el: HTMLElement, root: HTMLElement): Path | undefined => {
  const path: IslandStep[] = [];
  for (let at = el.parentElement; at !== root; at = at.parentElement) {
    if (at === null) return undefined;
    const step = slotSteps.get(at);
    if (step !== undefined) path.unshift(step);
  }
  return path;
};

// Named so reconcile.ts's NodeMap (BlockNode -> { el, entry }) can reference the exact same
// per-block entry shape without duplicating it structurally.
export interface OffsetMapEntry { markerId: PositionId; inlines: { node: Node; len: number }[] }
// `byMarker` is the caret's index: each block element by its marker's `zid`, kept in step with
// `blocks` by setEntry and dropEntry, the only writers. A mount keeps one map across reconciles.
export interface OffsetMap { readonly blocks: Map<HTMLElement, OffsetMapEntry>; readonly byMarker: Map<string, HTMLElement> }

// The single source of truth for the `data-z` key format, shared by render.ts (which writes
// it) and reconcile.ts (which both writes and reads it to match blocks across reconciles).
export const zid = (id: PositionId): string => `${id.peer}:${id.counter}`;

export const newOffsetMap = (): OffsetMap => ({ blocks: new Map(), byMarker: new Map() });
export const setEntry = (map: OffsetMap, el: HTMLElement, entry: OffsetMapEntry): void => {
  map.blocks.set(el, entry);
  map.byMarker.set(zid(entry.markerId), el);
};
export const dropEntry = (map: OffsetMap, el: HTMLElement): void => {
  const entry = map.blocks.get(el);
  if (entry === undefined) return;
  map.blocks.delete(el);
  const key = zid(entry.markerId);
  if (map.byMarker.get(key) === el) map.byMarker.delete(key);
};

// Blocks carry two names for two boundaries: data-z remains the view's compact internal
// reconciliation key, while id is the canonical serialized handle a host accepts and emits.
// Keeping both writes together prevents fresh render and replacement paths from drifting.
export const setBlockIdentity = (el: HTMLElement, id: PositionId): void => {
  el.setAttribute("data-z", zid(id));
  el.id = serializePositionId(id);
};

// Wraps `core` (the bare text node) in a fresh element from each listed mark with no value that
// `attrs` carries, in list order, outermost first. Returns the outermost wrapper, or `core` itself
// when none applies. These are the INNERMOST layer: the valued marks' elements and the
// decoration's <span class> are handled by captureInline, which coalesces consecutive runs
// sharing the same value under one shared element (see below) rather than wrapping each run.
const wrapMarks = (core: Node, attrs: Attrs, plain: readonly Mark[]): Node => {
  let node: Node = core;
  for (let i = plain.length - 1; i >= 0; i--) { // innermost first, so the last (i=0) wrap is outermost
    if (attrs[plain[i]!.definition.name] === true) {
      const w = markElement(plain[i]!, true);
      w.appendChild(node);
      node = w;
    }
  }
  return node;
};

// Reads a run's value for a mark that declares one, or undefined when it is absent, empty or not
// of the declared type: such a run draws no element for the mark.
const valueOf = (attrs: Attrs, { definition: { name, value } }: Mark): AttrValue<AttrType> | undefined => {
  const v = attrs[name];
  return v === "" ? undefined : fit(v, value!);
};

// Reads a run's `class` attr value (decoration overlay), or undefined when
// absent/empty/non-string.
const classOf = (attrs: Attrs): string | undefined => {
  const c = attrs["class"];
  return typeof c === "string" && c.length > 0 ? c : undefined;
};

// A deleted text's <del> around `inner`, naming its deleter in `data-deleted-by` when one is known:
// the raw name, which setAttribute stores as is (the serializer escapes it). Core gives it no colour.
const deleted = (inner: Node, peer: unknown): HTMLElement => {
  const el = document.createElement("del");
  if (typeof peer === "string" && peer.length > 0) el.setAttribute("data-deleted-by", peer);
  el.appendChild(inner);
  return el;
};

// What an island's element was last built from, kept against the element because a reused element
// is not drawn again: the canonical JSON of its `.props` and `.attrs`, the elements `ctx.slot`
// painted (`editable` ones are the regions the mount binds), and what each `ctx.blocks` call got
// (the slot's document, and the answer read from it). The element is reused while all of it still
// holds, and nothing else is looked at: a nested edit rewrites only `IslandRun.slots`, so typing in
// a slot the view painted keeps the element. Compared by value, because two separately built docs
// give a fresh `.props` object for an island that did not change. A slot whose document is the
// very object remembered has the same answer and is not walked. A WeakMap so an entry goes with
// its element. Each painted element also keeps the slot document it was painted from and what the
// view passed (its tag and attributes, before core stamped it), so a redraw can hand it back.
interface IslandMemo {
  readonly json: string;
  readonly painted: Map<string, { readonly el: HTMLElement; readonly editable: boolean; readonly doc: Doc | undefined; readonly passed: string }>;
  readonly answers: Map<string, { readonly doc: Doc | undefined; readonly ids: string }>;
}
const islandSeen = new WeakMap<HTMLElement, IslandMemo>();
// The elements inline-object views drew: each one opaque position whose interior is the view's,
// never the block's own text. reconcile.ts's partitionChildren and mount.ts's liveInlineLeaves
// do not descend into one.
export const inlineObjectElements = new WeakSet<Node>();
export const islandRegions = (el: HTMLElement): readonly { slotId: string; host: HTMLElement }[] =>
  [...(islandSeen.get(el)?.painted ?? [])].flatMap(([slotId, p]) => (p.editable ? [{ slotId, host: p.el }] : []));

const slotDoc = (node: IslandNode, key: string): Doc | undefined => {
  const docs = islandSlotDocs(node);
  return docs !== undefined && Object.hasOwn(docs, key) ? docs[key] : undefined;
};
const idsOf = (d: Doc | undefined): PositionId[] => (d === undefined ? [] : liveBlockIds(d));

// The render ctx handed to an island VIEW (islands/island-view.ts): the `data-z` key format,
// `slot`, `blocks` and `setAttr`, so a view (`@zettel/island-table`) builds its own DOM shell (a
// `<table>`) WITHOUT importing a render.ts internal. Built per island drawn, filling `memo`. `slot` paints
// the node's slot into the element (carrying the caller's views down to an island nested in it)
// and, unless the view asked otherwise, stamps and records the element as a region -- the first
// render of an island runs inside the mount's root binding construction, before any cell binding
// can exist, so the mount binds the recorded regions afterwards (`islandRegions`). `renderChild`
// is a `const` declared below, which `slot` only reaches when called. `drawn.done` is set once
// `render` has returned; a `slot` or `blocks` call after that is ignored, a `setAttr` before it
// throws. `drawn.el` is the element `render` returned, which `setAttr` hands to `byType.setAttr`.
// `last` is the memo of the shell this one replaces: an editable region whose slot document and
// passed element match what it painted there gets that element back, untouched, once (a region is
// where a mount's binding lives, and binding every cell again was the cost); `kept` holds those
// still recorded, by key, with the element each call was passed.
const islandRenderCtx = (
  byType: ViewsByType, node: IslandNode, memo: IslandMemo, drawn: Drawn,
  last: IslandMemo | undefined, kept: Map<string, { passed: HTMLElement; el: HTMLElement }>,
): IslandRenderCtx => ({
  zid,
  editable: byType.editable,
  setAttr: setAttrOf(byType, byType.islands.get(node.islandType)!.definition, node.id, drawn),
  blocks: (key) => {
    if (drawn.done) return [];
    const doc = slotDoc(node, key);
    const ids = idsOf(doc);
    memo.answers.set(key, { doc, ids: JSON.stringify(ids) });
    return ids;
  },
  slot: (key, el, opts) => {
    if (drawn.done) return el;
    // A second call with the same key replaces the first: what it painted and stamped is cleared.
    const previous = memo.painted.get(key);
    if (previous !== undefined) {
      previous.el.replaceChildren();
      previous.el.removeAttribute("contenteditable");
      previous.el.removeAttribute("data-z-slot");
      slotSteps.delete(previous.el);
    }
    kept.delete(key);
    const editable = opts?.editable !== false;
    const doc = slotDoc(node, key);
    const passed = JSON.stringify([el.tagName, ...[...el.attributes].map((a) => [a.name, a.value])]);
    const before = last?.painted.get(key);
    last?.painted.delete(key);
    if (editable && before !== undefined && before.editable && before.doc === doc && before.passed === passed) {
      memo.painted.set(key, before);
      kept.set(key, { passed: el, el: before.el });
      return before.el;
    }
    memo.painted.set(key, { el, editable, doc, passed });
    slotSteps.set(el, { islandId: node.id, slotId: key });
    // Index 0: a slot's children are rendered independently, so a shadow's view key is
    // scoped to its own throwaway map and never competes with the root's.
    const map = newOffsetMap();
    const tree = Object.hasOwn(node.slots, key) ? node.slots[key] : undefined;
    el.replaceChildren(...(tree?.children ?? []).map((child) => renderChild(child, map, 0, byType)));
    el.setAttribute("contenteditable", String(editable));
    if (editable) el.setAttribute("data-z-slot", `${zid(node.id)}|${key}`);
    return el;
  },
});

// Builds the inline (text/placeholder) DOM nodes for `b.inline` into `el`, along with the
// caret-filler <br> when the block has no editable line of its own. Returns the
// (node,len) capture read into the block's OffsetMap entry. Shared by render.ts's create path
// and reconcile.ts's patch path so the OffsetMap shape is identical regardless of which one
// built it.
//
// `existing`, when given, lets a patch reuse the block's PREVIOUS text nodes and <br>
// positionally (updating `.data` only where it differs) instead of always creating fresh
// ones — this is what lets reconcile preserve inline-node identity across a text-only edit.
// Omit it (render's create path, and reconcile's tag-change path building a brand-new
// element) to always create fresh nodes. `existing.islands`, when given, similarly lets a
// patch reuse a previous table-island's `<table>` element (and its ENTIRE interior)
// verbatim, keyed by its `data-z-island` value -- see the table branch below.
//
// Deliberately does NOT touch `map` itself: callers record the entry with setEntry.
export const captureInline = (
  el: HTMLElement,
  b: BlockNode,
  byType: ViewsByType,
  existing?: { readonly texts: readonly Text[]; readonly br: HTMLBRElement | undefined; readonly islands?: ReadonlyMap<string, HTMLElement> },
): { node: Node; len: number }[] => {
  // MINIMAL MOVE, same discipline as reconcileChildren's cursor. Every direct child of `el` is
  // placed through `place` rather than appended, because appending an ALREADY-ATTACHED node is a
  // remove-then-insert per the DOM insert algorithm -- not the "no-op move" the island branch
  // below used to claim. The node that pays for this is the island shell: partitionChildren
  // deliberately leaves it attached (it is reference-stable, reused via `existing.islands`) while
  // sweeping the text around it, so an append-based pass put the new text AFTER it and then had
  // to move the island back into order. That move detached the shell -- and with it a live
  // `<img loading="lazy">`, which re-arms its deferred load on re-insertion. Inserting before the
  // cursor instead means the island never has to move at all, so it is never detached.
  // `Node`, NOT `ChildNode`: this file imports `ChildNode` from `@zettel/projection`, so the bare
  // name here means a PROJECTION node, not a DOM one. Typed wrong it still ran (esbuild strips
  // types) and `tsc` rejected it. `Node` carries `parentNode`, `nextSibling` and `nodeType`, which is all this cursor uses.
  let cursor: Node | null = el.firstChild;
  const before = textBefore.get(el);
  const place = (node: Node): void => {
    // The cursor can be orphaned mid-pass -- a stale island shell is removed at the end of this
    // function, a leftover text node is dropped. insertBefore against a reference that is no
    // longer our child throws NotFoundError, so fall back to appending.
    if (cursor !== null && cursor.parentNode !== el) cursor = null;
    // The view's own nodes come first: step over them, up to the one the text goes before.
    while (cursor !== null && viewOwned.has(cursor) && cursor !== before) cursor = cursor.nextSibling;
    if (cursor === node) { cursor = node.nextSibling; return; } // already exactly where it belongs
    el.insertBefore(node, cursor);
  };

  const existingTexts = existing?.texts ?? [];
  const existingIslands = existing?.islands;
  const usedIslandKeys = new Set<string>();
  let ti = 0; // index into existingTexts -- advances only for non-table-island inline items (a
  // table island consumes NO existingTexts slot; see the table branch below), so it can drift
  // from the loop index `i` once a table island has been seen.
  const inlines: { node: Node; len: number }[] = [];
  let anyText = false;
  // The block's last text content, for the trailing-newline filler decision below.
  let lastText = "";
  // The COALESCING wrappers, outermost first: one level per listed mark that declares a value,
  // in list order, then the <span class> for the decoration overlay. Each stays open across
  // consecutive runs sharing its exact value, so link[1,10)+bold[4,7)'s three projected runs
  // (link / link+bold / link) become ONE anchor with a nested <strong> rather than three
  // adjacent <a> elements -- and a gloss decoration with bold over its middle stays ONE span
  // rather than becoming three adjacent .gloss elements (three dotted underlines, three hover
  // targets). The projection splits a covered range at every mark-attr boundary (mergeInline
  // coalesces only EQUAL attrs), so without this the wrapper count tracks the mark boundaries
  // instead of the painted range. A level is undefined while closed.
  const open: ({ readonly value: unknown; readonly el: HTMLElement } | undefined)[] = [];
  for (let i = 0; i < b.inline.length; i++) {
    const inl = b.inline[i]!;
    // An island VIEW listed in `views` (islands/island-view.ts) owns this island's DOM
    // shell (a table's `ce=false` <table> with `ce=true` cell hosts, built by the view's
    // render), reused verbatim (interior untouched) when a previous generation's shell with
    // the same islandId is available AND still holds what it was built from (see islandSeen
    // above); otherwise the stale shell is discarded and a fresh one built, which is what makes
    // a live structural dispatch actually RENDER. This is BEFORE the generic placeholder
    // branch below, which still handles every island/inline-object with NO listed view.
    if (inl.kind === "island") {
      const listed = byType.islands.get(inl.islandType);
      if (listed) {
        open.length = 0; // an island can't sit inside a coalesced run
        const key = zid(inl.id);
        usedIslandKeys.add(key);
        const cached = existingIslands?.get(key);
        // What the view is handed: the declared attributes and props whose values fit. The shell
        // is kept while those hold; a stored prop the view cannot see changes nothing it drew.
        const attrs = fitting(inl.attrs, listed.definition.attrs);
        const props = fitting(inl.props, listed.definition.props);
        const propsAttrsJson = `${canonicalJson(props)}|${canonicalJson(attrs)}`;
        const seen = cached === undefined ? undefined : islandSeen.get(cached);
        const reusable = seen !== undefined && seen.json === propsAttrsJson
          && [...seen.answers].every(([k, a]) => {
            const doc = slotDoc(inl, k);
            if (doc === a.doc) return true;
            if (JSON.stringify(idsOf(doc)) !== a.ids) return false;
            seen.answers.set(k, { doc, ids: a.ids }); // an equal answer: remember the latest document
            return true;
          });
        let islandEl: HTMLElement;
        if (cached !== undefined && reusable) {
          islandEl = cached; // verbatim reuse: this just relocates it back into position (a
          // no-op move when it's already there); its interior is NEVER touched here.
        } else {
          cached?.remove(); // stale shell (this island's own props changed) -- don't leave two
          const memo: IslandMemo = { json: propsAttrsJson, painted: new Map(), answers: new Map() };
          const drawn: Drawn = { done: false };
          const kept = new Map<string, { passed: HTMLElement; el: HTMLElement }>();
          try {
            islandEl = listed.view(islandNodeWith(inl, attrs, props), islandRenderCtx(byType, inl, memo, drawn, cached && islandSeen.get(cached), kept));
          } finally {
            drawn.done = true;
          }
          // A kept region left out while the unpainted element passed for it was placed: a blank
          // region that no binding would find.
          for (const { passed, el } of kept.values()) {
            if (islandEl.contains(passed) && !islandEl.contains(el)) {
              throw new Error(`island view "${inl.islandType}" placed the element it passed to ctx.slot: place the element ctx.slot returns`);
            }
          }
          drawn.el = islandEl;
          islandEl.setAttribute("data-z-island", key); // core's, not the view's: every read of it is core's
          islandEl.setAttribute("contenteditable", "false"); // core's too: an island shell is never itself editable
          islandSeen.set(islandEl, memo);
        }
        place(islandEl);
        inlines.push({ node: islandEl, len: 1 }); // ONE opaque inline position, same as a live island offset
        anyText = true;
        lastText = ""; // an island is not text: it paints its own box, so it ends no line
        continue;
      }
    }
    // An inline object's listed view draws it as one non-editable position, built fresh each time.
    const object = inl.kind === "inline-object" ? byType.objects.get(inl.objectType)?.(inl.props) ?? null : null;
    if (object !== null) {
      open.length = 0;
      object.setAttribute("contenteditable", "false");
      inlineObjectElements.add(object);
      place(object);
      inlines.push({ node: object, len: 1 });
      anyText = true; lastText = "";
      continue;
    }
    // Islands and inline objects without a view (or whose view drew nothing) retain their
    // one-position placeholder.
    const target = inl.kind === "text" ? inl.text : "￼";
    const node = existingTexts[ti] ?? document.createTextNode(target);
    if (node.data !== target) node.data = target;
    // Wrap by the marks with no value; the bare text node when unmarked. They are the INNERMOST
    // layer, inside the coalescing wrappers applied below. Re-wrapped fresh every time — the
    // wrapper is cheap; the TEXT node identity (recorded below) is what selection needs
    // preserved across reconcile. `node` itself is never wrapped in place: the OffsetMap always
    // records the TEXT node, never any wrapper.
    let inner = inl.kind === "text" ? wrapMarks(node, inl.attrs, byType.plain) : node;
    // showDeleted reading: a tombstoned text node is struck through. <del> is the semantic
    // strike; `data-deleted-by` names its deleter, for a host to colour. Deleted nodes carry no
    // marks/link/class (segment emits only {deleted, deletedBy}), so `inner` here is the bare text
    // node — the <del> is its sole wrapper. Live nodes never enter this branch, so the live
    // editor's DOM has no <del>.
    if (inl.kind === "text" && inl.attrs["deleted"] === true) inner = deleted(inner, inl.attrs["deletedBy"]);
    // The coalescing wrappers, closed then opened OUTERMOST-FIRST. The first level whose value
    // differs from the open one closes, and every level inside it closes with it; a change at an
    // inner level alone reopens inside the SAME still-open outer elements. A placeholder carries
    // no values, so it closes them all.
    const wanted = inl.kind === "text" ? [...byType.valued.map((m) => valueOf(inl.attrs, m)), classOf(inl.attrs)] : [];
    let k = 0;
    while (k < wanted.length && open[k]?.value === wanted[k]) k++;
    open.length = k;
    let parent: HTMLElement | undefined;
    for (const level of open) parent = level?.el ?? parent;
    for (let j = k; j < wanted.length; j++) {
      const value = wanted[j];
      if (value === undefined) { open.push(undefined); continue; }
      const w = j < byType.valued.length ? markElement(byType.valued[j]!, value) : Object.assign(document.createElement("span"), { className: value });
      if (parent) parent.appendChild(w); else place(w);
      open.push({ value, el: w });
      parent = w;
    }
    if (parent) parent.appendChild(inner); else place(inner);
    inlines.push({ node, len: target.length });
    anyText = anyText || target.length > 0;
    if (target.length > 0) lastText = target;
    ti++;
  }
  for (let i = ti; i < existingTexts.length; i++) existingTexts[i]!.remove();
  // Any previous-generation table island not re-matched above (its islandId is no longer
  // among `b.inline`, e.g. removed) is genuinely gone — remove its shell from the DOM.
  if (existingIslands) for (const [key, tableEl] of existingIslands) if (!usedIslandKeys.has(key)) tableEl.remove();

  // Caret filler for a block whose own line the caret could not otherwise occupy.
  // Two cases, one reason — a line with no box is a line no caret can occupy:
  //   - no text at all (the empty block), and
  //   - text ENDING in a newline. A trailing "\n" in a `white-space: pre-wrap` block
  //     paints no line box after itself, so Blink snaps a caret aimed past it back in
  //     FRONT of it, and the next characters typed land before the newline instead of on
  //     the new line. Measured in real Chromium: typing "one", Enter, "two"
  //     inside a fence produced "onetwo\n". jsdom cannot see this — it has no layout —
  //     which is exactly why that gate runs in a browser.
  // A block with children gets no filler, unless its view named its text host with `ctx.text`:
  // that block keeps a line of its own for its text, or a caret at its content start would fall
  // into the first child and typing would edit that child instead.
  const endsWithNewline = lastText.endsWith("\n");
  const needsBr = (!anyText || endsWithNewline) && (b.children.length === 0 || namedHosts.has(el));
  if (needsBr) place(existing?.br ?? document.createElement("br"));
  else if (existing?.br) existing.br.remove();

  return inlines;
};

// Fully renders a fresh element for `b` (and its children) with no reuse. Exported so
// reconcile.ts can build brand-new subtrees (inserted blocks) the same way render.ts does,
// keeping the two code paths identical.
/**
 * Build a block and its whole subtree.
 *
 * `nodeMap`, when given, is filled in as the subtree is built -- one entry per block, descendants
 * included. Without it, a freshly rendered subtree contributed exactly ONE entry (its root), so
 * every block inside a container was invisible to reconcile's reference-skip on the next pass and
 * the first keystroke after mount rebuilt the lot: 201 of 201 in a list, against 1 of 200
 * root-level paragraphs. The old comment at reconcile's call site reasoned that descendants
 * "become reference-skip candidates once the projector's cache has had a chance to hand back
 * stable BlockNode objects on some later call" -- but the projector is ready immediately (198 of
 * 200 children are reference-identical at generation 2, measured), so the only thing missing was
 * the map entry. Recording here costs one Map.set per block on a path that is already building that
 * block. Gate 1d.
 */
export const renderBlock = (
  b: BlockNode,
  map: OffsetMap,
  byType: ViewsByType,
  nodeMap?: Map<BlockNode, { el: HTMLElement; entry: OffsetMapEntry }>,
): HTMLElement => {
  const el = blockElement(b.blockType, b.attrs, b.id, byType);
  setBlockIdentity(el, b.id);
  const inlines = captureInline(hostOf(el), b, byType);
  for (const child of b.children) el.appendChild(renderBlock(child, map, byType, nodeMap));
  const entry = { markerId: b.id, inlines };
  setEntry(map, el, entry);
  nodeMap?.set(b, { el, entry });
  return el;
};

// A shadow container's DOM key. Deliberately NOT `data-z`: it is a view-local handle for
// reconcile's element matching, never a document identity, and nothing may resolve it against
// the Doc. Derived from the group's first member so it survives text edits (which cannot
// change group membership — that would be a structural change, which rebuilds the forest).
export const shadowKey = (s: ShadowNode, index: number): string =>
  `$shadow:${s.children[0] === undefined ? String(index) : zid(s.children[0].id)}`;

// Renders a shadow container: a real element (so the reading is correctly nested and the
// ul/ol CSS applies) that contributes NOTHING to the OffsetMap and carries no `data-z`.
// Selection, caret mapping, and every write path resolve through `map.blocks`, so a shadow
// is structurally invisible to all of them — it cannot capture a caret or receive a write.
const renderShadow = (s: ShadowNode, map: OffsetMap, index: number, byType: ViewsByType): HTMLElement => {
  const el = blockElement(s.blockType, undefined, undefined, byType);
  el.setAttribute("data-z-shadow", shadowKey(s, index));
  for (const child of s.children) el.appendChild(renderBlock(child, map, byType));
  return el;
};

export const renderChild = (c: ChildNode, map: OffsetMap, index: number, byType: ViewsByType): HTMLElement =>
  c.kind === "shadow" ? renderShadow(c, map, index, byType) : renderBlock(c, map, byType);

// `views`: the views this surface draws, none when omitted. A block with no listed view is a
// `<div data-block-type>`; a mark with no listed view
// draws its text unwrapped; an island or inline object with none is the `￼` placeholder,
// silently. They are threaded through to renderBlock and on to captureInline.
export const render = (tree: ProjTree, opts?: { views?: readonly View[] | undefined }): { root: HTMLElement; map: OffsetMap } => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  const map = newOffsetMap();
  const byType = viewsByType(opts?.views);
  tree.children.forEach((b, i) => root.appendChild(renderChild(b, map, i, byType)));
  return { root, map };
};

// The INERT sibling of `render()` -- same block composition, no editable promise. Exists so a
// read-only surface (a time-machine scrubber, say) can render
// a past Doc through the SAME block renderers the live editor uses -- identical typography,
// which is what makes a cross-fade between a scrub position and the live document honest --
// without ever constructing the one thing that makes a DOM subtree editable. `render()` above
// sets `contenteditable="true"` on its root; that line IS the promise
// ("an editable surface is a PROMISE THE JAVASCRIPT MAKES, and it can only make it once it can
// keep it"). `renderInert` is everything `render()` does
// MINUS that one line -- deliberately kept as a sibling in this same file, immediately below
// `render()`, rather than left for a caller to hand-compose from `renderChild`/`renderBlock`:
// keeping them adjacent is what stops the two from drifting apart (e.g. `render()` growing a
// second attribute that also implies editability, with no corresponding update here). No
// `OffsetMap` is returned: an inert surface has no selection to resolve and no reconcile pass to
// key against, so the map that `render()`'s live callers need has no reader here -- returning
// one anyway would be public surface with no purpose, and callers that construct their own
// throwaway map internally (as this function does) already get the caret-filler/list-shadow
// behaviour `renderChild` provides without exposing that map outward.
// `views` as for `render`. `editable: false` tells the views they draw output (`toHtml`), not a
// surface; omitted, they draw as for an editor.
export const renderInert = (tree: ProjTree, opts?: { views?: readonly View[] | undefined; editable?: boolean | undefined }): HTMLElement => {
  const root = document.createElement("div");
  const map = newOffsetMap();
  const byType = viewsByType(opts?.views, undefined, opts?.editable);
  tree.children.forEach((b, i) => root.appendChild(renderChild(b, map, i, byType)));
  return root;
};
