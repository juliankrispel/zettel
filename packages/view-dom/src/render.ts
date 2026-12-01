import { canonicalJson, liveBlockIds, serializePositionId, type AttrType, type AttrTypes, type AttrValue, type AttrValues, type Doc, type PositionId, type Attrs, type IslandStep, type Path, type Props } from "@zettel/model";
import { attrFits, islandSlotDocs, type ProjTree, type BlockNode, type ChildNode, type IslandNode, type ShadowNode } from "@zettel/projection";
import type { Block, InlineObject, Island, IslandRenderCtx, Mark, View } from "./islands/island-view.js";
import { defaultViews } from "./default-views.js";

// The listed views, found once: blocks, islands and inline objects by name, and the marks in list order,
// those that declare a value apart from those that do not (they nest differently, see
// captureInline). `setAttr` is what a view's `ctx.setAttr` hands its island's element to once the
// name is checked: a mount's commit, or nothing. Maps, so a type named `constructor` or
// `toString` finds no view rather than a function. Omitted views are `defaultViews`.
export type SetAttr = (islandEl: HTMLElement, islandId: PositionId, name: string, value: string | number | boolean) => void;
export interface ViewsByType {
  readonly blocks: ReadonlyMap<string, Block>;
  readonly islands: ReadonlyMap<string, Island>;
  readonly objects: ReadonlyMap<string, (props: Props) => HTMLElement | null>;
  readonly valued: readonly Mark[];
  readonly plain: readonly Mark[];
  readonly setAttr?: SetAttr | undefined;
}
// A value, when it fits the declared type.
const fit = (value: unknown, type: AttrType): AttrValue<AttrType> | undefined =>
  attrFits(value, type) ? value as AttrValue<AttrType> : undefined;
// Of `values`, those a view may be handed: each name `declared` declares, where its value fits.
const fitting = (values: Readonly<Record<string, unknown>>, declared: AttrTypes): AttrValues<AttrTypes> =>
  Object.fromEntries(Object.entries(declared).flatMap(([name, type]) => {
    const value = fit(values[name], type);
    return value === undefined ? [] : [[name, value] as const];
  }));
const carriesOnly = (node: IslandNode, shown: AttrValues<AttrTypes>): node is IslandNode & { readonly attrs: AttrValues<AttrTypes> } =>
  Object.keys(node.attrs).length === Object.keys(shown).length;
export const viewsByType = (views: readonly View[] = defaultViews, setAttr?: SetAttr): ViewsByType => {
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
  return { blocks, islands, objects, valued, plain, setAttr };
};

// A block's empty element: its listed view's, or a `<div data-block-type>` when it has none. What
// it was drawn as, its type and the element's HTML, is kept against it, so reconcile can tell
// whether a redraw changes anything.
const drawnAs = new WeakMap<HTMLElement, string>();
export const blockElement = (blockType: string, attrs: Readonly<Record<string, unknown>> | undefined, byType: ViewsByType): HTMLElement => {
  const entry = byType.blocks.get(blockType);
  const drawn = entry?.view?.(fitting(attrs ?? {}, entry.definition.attrs));
  if (drawn?.hasChildNodes()) throw new Error(`block view "${blockType}" must return an empty element`);
  const el = drawn ?? document.createElement("div");
  if (drawn === undefined) el.setAttribute("data-block-type", blockType);
  drawnAs.set(el, blockType + el.outerHTML);
  return el;
};
export const drawnAlike = (a: HTMLElement, b: HTMLElement): boolean => drawnAs.get(a) === drawnAs.get(b);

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
export interface OffsetMap { blocks: Map<HTMLElement, OffsetMapEntry> }
export const DETAILS_TOGGLE_ATTR = "data-z-details-toggle";

// The `<summary>` inlineHostForBlock put in a details block's element, if there is one.
export const summaryOf = (el: HTMLElement): HTMLElement | undefined =>
  Array.from(el.children).find((child) => child.tagName === "SUMMARY" && !child.hasAttribute("data-z")) as HTMLElement | undefined;

export const inlineHostForBlock = (el: HTMLElement, b: BlockNode): HTMLElement => {
  if (b.blockType !== "details") return el;
  const existing = summaryOf(el);
  const summary = existing ?? document.createElement("summary");
  if (existing === undefined) el.prepend(summary);
  if (summary.querySelector(`:scope > [${DETAILS_TOGGLE_ATTR}]`) === null) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "z-details-toggle";
    toggle.setAttribute(DETAILS_TOGGLE_ATTR, "true");
    toggle.setAttribute(CARD_PART_ATTR, "true");
    toggle.setAttribute("contenteditable", "false");
    const sync = (): void => {
      const open = (el as HTMLDetailsElement).open;
      toggle.setAttribute("aria-label", open ? "Collapse details" : "Expand details");
      toggle.setAttribute("aria-expanded", String(open));
    };
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      (el as HTMLDetailsElement).open = !(el as HTMLDetailsElement).open;
      sync();
    });
    sync();
    summary.prepend(toggle);
  }
  return summary;
};

// The single source of truth for the `data-z` key format, shared by render.ts (which writes
// it) and reconcile.ts (which both writes and reads it to match blocks across reconciles).
export const zid = (id: PositionId): string => `${id.peer}:${id.counter}`;

// Blocks carry two names for two boundaries: data-z remains the view's compact internal
// reconciliation key, while id is the canonical handle accepted and emitted by the CLI.
// Keeping both writes together prevents fresh render and replacement paths from drifting.
export const setBlockIdentity = (el: HTMLElement, id: PositionId): void => {
  el.setAttribute("data-z", zid(id));
  el.id = serializePositionId(id);
};

// Ordered-list numbering is container state, stored on the container marker and carried on the
// node as its `start` attribute. Read it from there rather than inferring it from the first item:
// the item text no longer contains the trigger after the input rule consumes `2.`.
export const syncOrderedListStart = (el: HTMLElement, b: BlockNode): void => {
  if (b.blockType !== "ordered-list") return;
  const start = b.attrs?.["start"];
  if (typeof start === "number" && Number.isSafeInteger(start)) {
    el.setAttribute("start", String(start));
  } else {
    el.removeAttribute("start");
  }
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

// A PROPOSAL'S PAINT (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §5). Core's
// own wrappers, not views: the value is the thread handle.
// <ins>/<del> are the semantic pair for "proposed to add / proposed to remove"; the class keeps
// them distinct from the showDeleted reading's tombstone <del> (which carries `del-author-*`).
const wrapSuggest = (core: Node, attrs: Attrs): Node => {
  let node = core;
  for (const [attr, tag] of [["suggest-insert", "ins"], ["suggest-delete", "del"]] as const) {
    if (typeof attrs[attr] === "string") {
      const w = document.createElement(tag);
      w.className = "zsuggest";
      w.setAttribute("data-z-suggestion", attrs[attr]);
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

// Reads a run's `class` attr value (decoration overlay, Task 1-2), or undefined when
// absent/empty/non-string.
const classOf = (attrs: Attrs): string | undefined => {
  const c = attrs["class"];
  return typeof c === "string" && c.length > 0 ? c : undefined;
};

// A list-item's checkbox state: its `checked` attribute when that holds a boolean, otherwise
// none (the item renders without a box). Shared by render and reconcile so they agree.
export const taskStateOf = (b: BlockNode): boolean | undefined => {
  if (b.blockType !== "list-item") return undefined;
  const checked = b.attrs?.["checked"];
  return typeof checked === "boolean" ? checked : undefined;
};

// The box's state is written as ATTRIBUTES as well as the `checked` property, on the box and on
// the item. A copy is serialized from attributes, never properties -- with the property alone
// every copied todo pasted unchecked -- and a selection that starts in an item's text leaves the
// box itself out of the copy while its <li> stays in, so the item carries the state too.
// Builds the checkbox and marks the host, but does NOT attach it: captureInline places every
// direct child of `el` through its minimal-move cursor, and a plain append here would land the
// box after whatever the stale-inline sweep left standing (an island shell), putting it last
// instead of first.
const taskCheckbox = (el: HTMLElement, checked: boolean): HTMLInputElement => {
  el.classList.add("z-task-list-item");
  el.setAttribute("data-z-checked", String(checked));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.toggleAttribute("checked", checked);
  box.className = "z-task-checkbox";
  box.setAttribute("data-z-task-checkbox", "true");
  box.setAttribute("contenteditable", "false");
  box.setAttribute("aria-label", checked ? "Mark task incomplete" : "Mark task complete");
  return box;
};

// A shared marker every VIEW-OWNED control node carries (today: the details toggle that
// inlineHostForBlock prepends into <summary>) -- a node that is not the block's own content.
// reconcile.ts's partitionChildren and captureInline's cursor step over it rather than sweeping
// it as stale inline content, mount.ts ignores input events whose target sits inside one, and
// clipboard-html.ts drops it from pasted HTML. Exported so those files check it without
// duplicating the literal string.
export const CARD_PART_ATTR = "data-z-card-part";
// A peer name → a plain CSS-class slug for `del-author-<slug>` / `ins-author-<slug>` (the
// showDeleted reading colours struck text by its deleter): lower-cased, every run of characters
// outside `[a-z0-9]` becomes `-`, leading/trailing `-` trimmed. Non-string / empty ⇒ undefined ⇒
// a bare <del> with no colour class. Two known limits: different names can fold to the same
// class (`a/b` and `a-b`), and a name with no ASCII letter or digit gets no class at all.
const slugOf = (deletedBy: unknown): string | undefined => {
  if (typeof deletedBy !== "string" || deletedBy.length === 0) return undefined;
  const s = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.length > 0 ? s : undefined;
};

// What an island's element was last built from, kept against the element because a reused element
// is not drawn again: the canonical JSON of its `.props` and `.attrs`, the elements `ctx.slot`
// painted (`editable` ones are the regions the mount binds), and what each `ctx.blocks` call got
// (the slot's document, and the answer read from it). The element is reused while all of it still
// holds, and nothing else is looked at: a nested edit rewrites only `IslandRun.slots`, so typing in
// a slot the view painted keeps the element. Compared by value, because two separately built docs
// give a fresh `.props` object for an island that did not change. A slot whose document is the
// very object remembered has the same answer and is not walked. A WeakMap so an entry goes with
// its element.
interface IslandMemo {
  readonly json: string;
  readonly painted: Map<string, { readonly el: HTMLElement; readonly editable: boolean }>;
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
const islandRenderCtx = (byType: ViewsByType, node: IslandNode, memo: IslandMemo, drawn: { done: boolean; el?: HTMLElement }): IslandRenderCtx => ({
  zid,
  setAttr: (name, value) => {
    const declared = byType.islands.get(node.islandType)!.definition.attrs;
    if (!Object.hasOwn(declared, name)) throw new Error(`setAttr: island "${node.islandType}" declares no attribute "${name}"`);
    if (!attrFits(value, declared[name]!)) throw new Error(`setAttr: island "${node.islandType}" attribute "${name}" takes ${JSON.stringify(declared[name])}`);
    if (!drawn.done) throw new Error("setAttr: called while drawing");
    if (drawn.el !== undefined) byType.setAttr?.(drawn.el, node.id, name, value);
  },
  blocks: (key) => {
    if (drawn.done) return [];
    const doc = slotDoc(node, key);
    const ids = idsOf(doc);
    memo.answers.set(key, { doc, ids: JSON.stringify(ids) });
    return ids;
  },
  slot: (key, el, opts) => {
    if (drawn.done) return;
    // A second call with the same key replaces the first: what it painted and stamped is cleared.
    const previous = memo.painted.get(key);
    if (previous !== undefined) {
      previous.el.replaceChildren();
      previous.el.removeAttribute("contenteditable");
      previous.el.removeAttribute("data-z-slot");
      slotSteps.delete(previous.el);
    }
    const editable = opts?.editable !== false;
    memo.painted.set(key, { el, editable });
    slotSteps.set(el, { islandId: node.id, slotId: key });
    // Index 0: a slot's children are rendered independently, so a shadow's view key is
    // scoped to its own throwaway map and never competes with the root's.
    const map: OffsetMap = { blocks: new Map() };
    const tree = Object.hasOwn(node.slots, key) ? node.slots[key] : undefined;
    el.replaceChildren(...(tree?.children ?? []).map((child) => renderChild(child, map, 0, byType)));
    el.setAttribute("contenteditable", String(editable));
    if (editable) el.setAttribute("data-z-slot", `${zid(node.id)}|${key}`);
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
// Deliberately does NOT touch `map` itself: callers must call `map.blocks.set(el, ...)` only
// AFTER recursing into `b.children` (see findBlock in selection.ts, which relies on map.blocks
// iterating in post-order — every child block's entry before its parent's — to resolve a DOM
// node to its deepest containing block without extra depth-tracking).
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
  // types) and `tsc` rejected it -- shipped in 0.169.3 and caught later by a typecheck nobody had
  // run. `Node` carries `parentNode`, `nextSibling` and `nodeType`, which is all this cursor uses.
  let cursor: Node | null = el.firstChild;
  const place = (node: Node): void => {
    // The cursor can be orphaned mid-pass -- a stale island shell is removed at the end of this
    // function, a leftover text node is dropped. insertBefore against a reference that is no
    // longer our child throws NotFoundError, so fall back to appending.
    if (cursor !== null && cursor.parentNode !== el) cursor = null;
    // A CARD PART (the details toggle that inlineHostForBlock prepends into <summary>) is owned
    // by its builder, not by this function.
    // partitionChildren skips these for the same reason. Step OVER them: inserting in front of
    // one would put this block's text before its own disclosure toggle.
    while (cursor !== null && cursor.nodeType === Node.ELEMENT_NODE
      && (cursor as Element).hasAttribute(CARD_PART_ATTR)) cursor = cursor.nextSibling;
    if (cursor === node) { cursor = node.nextSibling; return; } // already exactly where it belongs
    el.insertBefore(node, cursor);
  };

  const checked = taskStateOf(b);
  if (checked !== undefined) place(taskCheckbox(el, checked));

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
        const propsAttrsJson = `${canonicalJson(inl.props)}|${canonicalJson(inl.attrs)}`;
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
          const drawn: { done: boolean; el?: HTMLElement } = { done: false };
          try {
            // The view is handed the node itself when it carries only what its entry declares and
            // fits, else a copy with just those attributes.
            const shown = fitting(inl.attrs, listed.definition.attrs);
            islandEl = listed.view(carriesOnly(inl, shown) ? inl : { ...inl, attrs: shown }, islandRenderCtx(byType, inl, memo, drawn));
          } finally {
            drawn.done = true;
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
    let inner = inl.kind === "text" ? wrapSuggest(wrapMarks(node, inl.attrs, byType.plain), inl.attrs) : node;
    // showDeleted reading: a tombstoned text node is struck through. <del> is the
    // semantic strike; `del-author-<slug>` colours it by its deleter. Deleted nodes
    // carry no marks/link/class (Task 1 emits only {deleted, deletedBy}), so `inner`
    // here is the bare text node — the <del> is its sole wrapper. Live nodes never
    // enter this branch, so the live editor's DOM has no <del>.
    if (inl.kind === "text" && inl.attrs["deleted"] === true) {
      const del = document.createElement("del");
      const slug = slugOf(inl.attrs["deletedBy"]);
      if (slug !== undefined) del.className = `del-author-${slug}`;
      del.appendChild(inner);
      inner = del;
    }
    // THE OTHER HALF OF A DIFF READING (2026-09-23): text a NAMED WRITE added, in a reading
    // scoped to a set of writes. <ins> is <del>'s semantic pair and takes the same author-slug
    // rule, so a read-only surface can show both halves of what changed without a second
    // renderer inventing its own paint. Absent from the live editor's DOM for the same reason
    // <del> is: nothing sets `inserted` unless a change set was asked for, and a change set
    // never reaches a `mount()` -- a tombstone occupies no live offset, so the DOM and the model
    // would disagree over it (block-text.ts's binding note).
    if (inl.kind === "text" && inl.attrs["inserted"] === true) {
      const ins = document.createElement("ins");
      const slug = slugOf(inl.attrs["insertedBy"]);
      if (slug !== undefined) ins.className = `ins-author-${slug}`;
      ins.appendChild(inner);
      inner = ins;
    }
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
  //     the new line. Measured in real Chromium (M2.5 Task 10): typing "one", Enter, "two"
  //     inside a fence produced "onetwo\n". jsdom cannot see this — it has no layout —
  //     which is exactly why that gate runs in a browser.
  // A container (has children) usually gets no filler: a real child block element exists
  // for the caret to land on. A list-item is the exception because it can own both inline
  // text and a sub-list; without a line of its own, a caret at its content start falls into
  // the first child item and typing edits that child instead.
  const endsWithNewline = lastText.endsWith("\n");
  const needsBr = (!anyText || endsWithNewline) && (b.children.length === 0 || b.blockType === "list-item" || b.blockType === "details");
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
 * the record. Recording here costs one Map.set per block on a path that is already building that
 * block. Gate 1d.
 */
export const renderBlock = (
  b: BlockNode,
  map: OffsetMap,
  byType: ViewsByType,
  nodeMap?: Map<BlockNode, { el: HTMLElement; entry: OffsetMapEntry }>,
): HTMLElement => {
  const el = blockElement(b.blockType, b.attrs, byType);
  setBlockIdentity(el, b.id);
  // A PASSAGE A NAMED WRITE REMOVED, named on the element so a surface can show it as gone rather
  // than inferring it from "every word in here is struck" -- which is also true of a paragraph
  // somebody rewrote from scratch. Absent from the live editor's DOM: only a diff reading marks
  // a block this way.
  if (b.removed === true) el.setAttribute("data-z-removed", "true");
  syncOrderedListStart(el, b);
  const inlines = captureInline(inlineHostForBlock(el, b), b, byType);
  for (const child of b.children) el.appendChild(renderBlock(child, map, byType, nodeMap));
  const entry = { markerId: b.id, inlines };
  map.blocks.set(el, entry);
  // AFTER the recursion, so the map fills in post-order exactly as reconcileChildren records it.
  nodeMap?.set(b, { el, entry });
  return el;
};

// A shadow container's DOM key. Deliberately NOT `data-z`: it is a view-local handle for
// reconcile's element matching, never a record identity, and nothing may resolve it against
// the Doc. Derived from the group's first member so it survives text edits (which cannot
// change group membership — that would be a structural change, which rebuilds the forest).
export const shadowKey = (s: ShadowNode, index: number): string =>
  `$shadow:${s.children[0] === undefined ? String(index) : zid(s.children[0].id)}`;

// Renders a shadow container: a real element (so the reading is correctly nested and the
// ul/ol CSS applies) that contributes NOTHING to the OffsetMap and carries no `data-z`.
// Selection, caret mapping, and every write path resolve through `map.blocks`, so a shadow
// is structurally invisible to all of them — it cannot capture a caret or receive a write.
const renderShadow = (s: ShadowNode, map: OffsetMap, index: number, byType: ViewsByType): HTMLElement => {
  const el = blockElement(s.blockType, undefined, byType);
  el.setAttribute("data-z-shadow", shadowKey(s, index));
  for (const child of s.children) el.appendChild(renderBlock(child, map, byType));
  return el;
};

export const renderChild = (c: ChildNode, map: OffsetMap, index: number, byType: ViewsByType): HTMLElement =>
  c.kind === "shadow" ? renderShadow(c, map, index, byType) : renderBlock(c, map, byType);

// `views`: the views this surface draws, `defaultViews` when omitted. A mark with no listed view
// draws its text unwrapped; an island or inline object with none is the `￼` placeholder,
// silently. They are threaded through to renderBlock and on to captureInline.
export const render = (tree: ProjTree, opts?: { views?: readonly View[] | undefined }): { root: HTMLElement; map: OffsetMap } => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  const map: OffsetMap = { blocks: new Map() };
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
// `views` as for `render`.
export const renderInert = (tree: ProjTree, opts?: { views?: readonly View[] | undefined }): HTMLElement => {
  const root = document.createElement("div");
  const map: OffsetMap = { blocks: new Map() };
  const byType = viewsByType(opts?.views);
  tree.children.forEach((b, i) => root.appendChild(renderChild(b, map, i, byType)));
  return root;
};
