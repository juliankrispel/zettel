import type { ProjTree, BlockNode, ChildNode as ProjChild } from "@zettel/projection";
import type { View } from "./islands/island-view.js";
import { childSeq, groupSeq, isBlock, isGroup, tidy, type GroupPass, type Seq } from "./groups.js";
import { blockElement, captureInline, dropEntry, drawnFrom, hostOf, inlineObjectElements, newOffsetMap, renderBlock, setBlockIdentity, setEntry, shadowKey, viewOwned, viewsByType, zid, type OffsetMap, type OffsetMapEntry, type ViewsByType } from "./render.js";

// Node map: BlockNode (the projector's own object identity) -> the element + offset entry it
// produced, for the blocks drawn now and no others. `reconcile` builds a fresh one every call;
// `redraw` keeps one and evicts every node it replaces (see there). Either way it never holds a
// node that is no longer drawn: a map that did would pin every historical ProjTree's BlockNodes
// (and their DOM elements) alive forever, the History-depth retention leak reborn in the view.
export type NodeMap = Map<BlockNode, { el: HTMLElement; entry: OffsetMapEntry }>;

// `gone`: every block or shadow element a pass took out of the DOM, so `redraw` can drop the
// entries of those that did not land somewhere else.
interface Counters { touched: number; removed: number; gone: HTMLElement[] }

// Splits an element's current children into (a) keyed block-child elements, indexed by their
// data-z, and (b) everything else (the block's own inline text/placeholder nodes plus an
// optional caret-filler <br>). Block-child elements are always the elements carrying data-z;
// nothing else in the tree does.
//
// The block's own inline content is a FLAT list of (bare-text | mark-wrapper) nodes at the
// top level, but a marked run's text node lives INSIDE its <strong>/<em> wrapper(s) (see
// wrapByAttrs in render.ts) rather than being a direct child itself. So `textNodes` walks
// each top-level non-block-child, non-<br> node and recurses into element wrappers to collect
// the TEXT node(s) nested inside, in document order — this is what lets captureInline below
// reuse a marked run's text node positionally instead of only ever seeing bare (unmarked)
// direct-child text nodes and creating a duplicate for every marked run.
const collectInlineTextNodes = (node: Node, out: Text[]): void => {
  if (node.nodeType === Node.TEXT_NODE) out.push(node as Text);
  else for (const child of kidsOf(node)) collectInlineTextNodes(child, out);
};

// A node's children, walked, never read from `childNodes` or `children`: in jsdom that read caches a
// live list on the node, and every later insert or removal under it rebuilds the whole list, so one
// read of the root's children made a paste of n lines cost O(n) a line.
const kidsOf = (node: Node): ChildNode[] => {
  const out: ChildNode[] = [];
  for (let c = node.firstChild; c !== null; c = c.nextSibling) out.push(c);
  return out;
};

const partitionChildren = (el: HTMLElement, inlineHost: HTMLElement = el): { blockChildren: Map<string, HTMLElement>; textNodes: Text[]; br: HTMLBRElement | undefined; staleInlineNodes: ChildNode[]; islands: Map<string, HTMLElement> } => {
  const blockChildren = new Map<string, HTMLElement>();
  const textNodes: Text[] = [];
  const staleInlineNodes: ChildNode[] = [];
  const islands = new Map<string, HTMLElement>();
  let br: HTMLBRElement | undefined;
  // The text host's own children, and the element's other children: the host's ancestors are passed through.
  const nodes = inlineHost === el
    ? kidsOf(el)
    : [...kidsOf(el).filter((node) => !node.contains(inlineHost)), ...kidsOf(inlineHost)];
  for (const node of nodes) {
    // The view's own nodes are never read, moved or removed here.
    if (viewOwned.has(node)) continue;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const key = (node as Element).getAttribute("data-z");
      if (key !== null) {
        blockChildren.set(key, node as HTMLElement);
        continue;
      }
      // A shadow container (render.ts's renderShadow) is a real element with no document
      // identity. It matches by its view-local key so reconcile can reuse it, but it is
      // NEVER recorded in the OffsetMap and never resolved against the Doc.
      const shadowK = (node as Element).getAttribute("data-z-shadow");
      if (shadowK !== null) {
        blockChildren.set(shadowK, node as HTMLElement);
        continue;
      }
      const islandKey = (node as Element).getAttribute("data-z-island");
      if (islandKey !== null) {
        // A table-island shell (render.ts's captureInline table branch): reference-stable
        // across outer edits, keyed separately from block children/text so it's neither
        // swept into staleInlineNodes (which would detach + never re-attach it, since
        // captureInline's table branch only reuses via `existing.islands`, not `existingTexts`)
        // nor walked by collectInlineTextNodes (which would otherwise harvest the cell
        // interior's text nodes as if they were this block's OWN inline content). Its interior
        // (cell hosts + their content) is NEVER reconciled here -- the cell binding owns it.
        islands.set(islandKey, node as HTMLElement);
        continue;
      }
      // An inline object's element is drawn fresh each time, and its text is the view's: swept,
      // never harvested.
      if (inlineObjectElements.has(node)) { staleInlineNodes.push(node); continue; }
      if ((node as Element).tagName === "BR") {
        br = node as HTMLBRElement;
        staleInlineNodes.push(node);
        continue;
      }
      // A mark wrapper (<strong>/<em>, possibly nested) — not a block child, not the <br>
      // filler, so it's part of this block's OWN inline content. Its text node(s) belong in
      // `textNodes` (in document order) so captureInline can reuse them positionally; the
      // wrapper ELEMENT itself goes in `staleInlineNodes` for removal (captureInline always
      // creates a FRESH wrapper per run -- see wrapByAttrs in render.ts -- so the old one would
      // otherwise be orphaned in place, empty, once its text node is reused into the new one).
      staleInlineNodes.push(node);
      collectInlineTextNodes(node, textNodes);
    } else if (node.nodeType === Node.TEXT_NODE) {
      textNodes.push(node as Text);
      staleInlineNodes.push(node);
    }
  }
  return { blockChildren, textNodes, br, staleInlineNodes, islands };
};

// Patches `el` in place so its inline text/placeholder content and caret filler match `b`,
// reusing existing text nodes positionally and updating `.data` only where it differs. Then
// recurses into `b.children` via reconcileChildren, matched against `existingBlockChildren`
// (defaults to `el`'s own keyed children — the normal reuse case). Callers that just
// created `el` fresh because the block's view drew a different element pass the OLD element's keyed children
// instead, so descendants whose id/blockType didn't change are moved into the new element
// rather than recreated (appendChild of an already-attached node relocates it in place).
// `prev`/`nodeMap`/`counters` are threaded straight through to the recursive reconcileChildren
// call so a child block can hit the reference-skip fast path independently of whether its
// parent did (a parent that changed doesn't imply its children did).
const reconcileBlockInto = (
  el: HTMLElement,
  b: BlockNode,
  map: OffsetMap,
  existingBlockChildren: Map<string, HTMLElement> | undefined,
  prev: NodeMap | undefined,
  nodeMap: NodeMap,
  counters: Counters,
  byType: ViewsByType,
): void => {
  const inlineHost = hostOf(el);
  const { blockChildren: ownBlockChildren, textNodes, br, staleInlineNodes, islands } = partitionChildren(el, inlineHost);
  const blockChildren = existingBlockChildren ?? ownBlockChildren;

  // Remove the block's OLD inline nodes (bare text, mark wrappers, and the <br> filler) —
  // captureInline (below) only ever APPENDS, reusing the TEXT node instances captured in
  // `textNodes` but always building fresh mark wrappers around them (see wrapByAttrs in
  // render.ts). Without this, a marked run's now-emptied old wrapper element would be left
  // behind as an orphaned sibling instead of being replaced, corrupting the DOM (this is the
  // known critical bug: reconciling a marked run duplicated its text and stranded the stale
  // wrapper). The block-child elements are NEVER touched here, combined-content block or not:
  // this projection's containment rules make it entirely reachable for a block to have BOTH
  // its own inline content and block children (e.g. a list-item with its own text plus a
  // nested sub-list — see the "combined content" tests below), and detaching an unchanged
  // child block just to fix ordering would be a remove-then-insert of a subtree nothing about
  // it changed, collapsing any live Selection/Range anchored inside it — exactly the
  // regression the MINIMAL-MOVE guarantee exists to prevent. Ordering is fixed up AFTER
  // captureInline runs instead, below, without ever detaching a block-child element.
  for (const node of staleInlineNodes) node.remove();

  // Same inline-capture logic render.ts's create path uses, just fed this block's PREVIOUS
  // text/br nodes so it patches them in place instead of always creating fresh ones.
  // captureInline only ever APPENDS to `el`, so when `el` still has block-child elements
  // attached (the combined-content case above) the freshly-built inline nodes land AFTER
  // them — the wrong document order (a block's own inline content must precede its child
  // blocks — see renderBlock and the cursor comment in reconcileChildren below).
  // `firstBlockChildEl`, captured before the call, is where they actually belong.
  const firstBlockChildEl = Array.from(ownBlockChildren.values())[0];
  const inlines = captureInline(inlineHost, b, byType, { texts: textNodes, br, islands });
  if (firstBlockChildEl && inlineHost === el) {
    // Move any non-block-child that is still SITTING AFTER the block children back in front of
    // them, preserving relative order. Two things this loop used to get wrong:
    //
    // It claimed to relocate "only BRAND-NEW nodes ... so it costs nothing selection-wise". That
    // was never true of an island shell: partitionChildren deliberately keeps one attached and
    // reused, so it arrives here as an existing node. Moving it is a remove-then-insert per the
    // DOM insert algorithm -- the very thing this file's MINIMAL-MOVE comment exists to avoid --
    // and it detached a live `<img loading="lazy">`, re-arming its deferred load.
    //
    // And it asked only for `data-z`, while partitionChildren counts BOTH `data-z` and
    // `data-z-shadow` as block children (render.ts sets the latter on a shadow container, and the
    // cursor walk below tests for both). A shadow container therefore failed the test, was taken
    // for inline content, and was dragged to the front of the block.
    //
    // Now: skip real block children under the same predicate the cursor walk uses, and move a
    // node only when it is genuinely out of order. With captureInline placing inline content
    // through its own cursor this is usually a no-op pass, which is the point.
    for (const node of kidsOf(el)) {
      const isBlockChild = node.nodeType === Node.ELEMENT_NODE
        && ((node as Element).hasAttribute("data-z") || (node as Element).hasAttribute("data-z-shadow"));
      if (isBlockChild) continue;
      // firstBlockChildEl FOLLOWS this node => the node already precedes the block children.
      if (node.compareDocumentPosition(firstBlockChildEl) & Node.DOCUMENT_POSITION_FOLLOWING) continue;
      el.insertBefore(node, firstBlockChildEl);
    }
  }

  reconcileChildren(el, b.children, blockChildren, map, prev, nodeMap, counters, byType);
  setEntry(map, el, { markerId: b.id, inlines });
};

// Reconciles `parentEl`'s block-element children against `blocks` (in projected order), given
// `existingByKey` (data-z -> element) captured from parentEl before this call. For each
// projected block `b`, first tries the REFERENCE-SKIP fast path: if the projector returned the
// SAME BlockNode object as last generation (`prev?.get(b)` hits), this block's whole projection
// is unchanged, so its element + offset entry are reused verbatim with no content patch, and
// `counters.touched` is NOT incremented (the whole point — an unchanged block costs only the
// pointer comparison, not a DOM patch). Only nested subtree-skip is not done: a block
// that DOES take the slow path still recurses into its own children via reconcileBlockInto,
// so an unchanged child of a changed parent can still hit the fast path on its own.
//
// Otherwise (changed or brand-new block) falls to the data-z structural path: a matched block's
// element is reused, with no view call, while its type and the attributes its view is handed are
// unchanged, and replaced by a fresh view call when they change; new blocks are freshly rendered; leftover
// unmatched elements are removed (`counters.removed++`). All kept/created elements are placed
// in projected order via a MINIMAL-MOVE cursor over parentEl's live children (see `cursor`
// below): an element already sitting at the cursor position is left exactly where it is —
// `appendChild`/`insertBefore` of an already-attached node is a remove-then-insert per the DOM
// "insert" algorithm, which resets any live Selection/Range anchored inside it even when its
// final position doesn't change. Only elements that are genuinely out of order, or newly
// created, get moved/inserted, so untouched elements keep their node identity AND their live
// DOM position when siblings are inserted/removed/reordered.
//
// `span`, given by redraw, narrows the call to a run of parentEl's children: `blocks` are the
// run's new blocks, numbered from `base` among all of them, the cursor starts after `after`
// (null: at the start), `end` is the first child after the run (null: none), and each placed
// element is pushed to `placed` in order.
const reconcileChildren = (
  parentEl: HTMLElement,
  blocks: readonly ProjChild[],
  existingByKey: Map<string, HTMLElement>,
  map: OffsetMap,
  prev: NodeMap | undefined,
  nodeMap: NodeMap,
  counters: Counters,
  byType: ViewsByType,
  span?: { after: ChildNode | null; end: ChildNode | null; base: number; placed: HTMLElement[] },
  seq: Seq = childSeq(parentEl),
): void => {
  // Remove stale (no-longer-projected) keyed elements FIRST, before placement, so the
  // cursor walk below only ever encounters block-children that are actually going to
  // survive this reconcile — a removed block never occupies a cursor slot that would
  // otherwise force an untouched later sibling to move around it.
  // A shadow's MEMBERS count as used at this level too. A block that becomes root-invalid
  // (e.g. retagged to `list-item`) is newly enclosed, so its element is still sitting here
  // at the parent level while the projection now nests it one deeper. Without this its
  // element would be swept as stale and the whole subtree — carets included — rebuilt.
  const base = span?.base ?? 0;
  const used = new Set<string>();
  blocks.forEach((b, i) => {
    if (b.kind !== "shadow") { used.add(zid(b.id)); return; }
    used.add(shadowKey(b, base + i));
    for (const c of b.children) used.add(zid(c.id));
  });
  for (const [key, el] of existingByKey) {
    if (!used.has(key)) {
      el.remove();
      counters.gone.push(el);
      counters.removed++;
    }
  }

  // The moving cursor: the child of parentEl that the NEXT placed block should end up before
  // (or immediately equal to, in the no-op case). Starts at parentEl's first keyed
  // block-child (skipping any leading inline text/<br> nodes, which are this block's OWN
  // content and always precede its child blocks — see captureInline/renderBlock) and only
  // ever advances forward, since every block placed this call is finalized in order.
  // `last` is the block placed before the next one: a block goes straight after it (see `Seq`).
  let cursor: ChildNode | null = span?.after ? seq.next(span.after) : seq.first();
  while (cursor && !isBlock(cursor)) cursor = seq.next(cursor);
  let last: ChildNode | null = span?.after ?? null;
  for (const [blockIndex, b] of blocks.entries()) {
    // SHADOW: a projection-synthesized container (no document identity, never in the
    // OffsetMap). Reuse its element while its type is unchanged, then reconcile its REAL
    // block children into it exactly as any other parent — so the items inside a repaired
    // list keep their element identity, and their carets, across edits.
    if (b.kind === "shadow") {
      const skey = shadowKey(b, base + blockIndex);
      const found = existingByKey.get(skey);
      let sel: HTMLElement;
      if (found && drawnFrom(found, b.blockType, undefined, byType)) {
        sel = found;
      } else {
        if (found) { if (found === cursor) cursor = seq.next(found); found.remove(); counters.gone.push(found); }
        sel = blockElement(b.blockType, undefined, undefined, byType);
        sel.setAttribute("data-z-shadow", skey);
      }
      // Match pool: the shadow's own current children, PLUS any member element still
      // living at the parent level (the newly-enclosed case). Adopting it lets the normal
      // reuse/retag path move it — preserving its descendants' element identity — instead
      // of rendering a fresh subtree.
      const pool = new Map(partitionChildren(sel).blockChildren);
      for (const c of b.children) {
        const ck = zid(c.id);
        const outer = pool.has(ck) ? undefined : existingByKey.get(ck);
        if (outer) pool.set(ck, outer);
      }
      reconcileChildren(sel, b.children, pool, map, prev, nodeMap, counters, byType);
      counters.touched++;
      if (sel === cursor) {
        cursor = seq.next(cursor);
      } else {
        // An adopted element may have BEEN the cursor; it now lives inside `sel`, so the
        // cursor no longer marks a position in parentEl. Fall back to appending (before the
        // first child after a span) — every later sibling appends in projected order too,
        // so ordering stays correct.
        if (cursor && !seq.holds(cursor)) cursor = span?.end ?? null;
        seq.place(sel, last, cursor);
      }
      last = sel;
      span?.placed.push(sel);
      continue;
    }
    const key = zid(b.id);

    const cached = prev?.get(b);
    let el: HTMLElement;
    if (cached && b.children.length === 0) {
      // FAST PATH: a reference-skipped LEAF block (no descendants to lose) -- reuse the exact
      // element + offset entry from last generation verbatim, and carry the cache entry forward
      // into the NEW generation's nodeMap so a later reconcile can still hit it as long as the
      // projector keeps handing back this same BlockNode object. Safe ONLY for a leaf: `map` may
      // be a FRESH OffsetMap (reconcile builds one every call), so this is the only branch that
      // copies an entry across generations rather than recording one afresh -- and a leaf's
      // single entry is its ENTIRE contribution to the map.
      el = cached.el;
      setEntry(map, el, cached.entry);
      nodeMap.set(b, cached);
    } else if (cached) {
      // A reference-skipped CONTAINER (has children): the leaf-only fast path above must NOT
      // fire here -- copying only `b`'s own entry would silently drop every descendant block's
      // entry from the fresh `map.blocks` (nothing else ever re-records them), so a caret
      // inside an untouched child of this container would collapse to the container's own
      // start (domPointToOffset) or make offsetToDomPoint throw "offset maps to no block".
      // Reuse the cached element but recurse via reconcileBlockInto so every nested block's
      // entry is re-recorded into the fresh maps -- same as the `existing && sameTag` branch
      // below, just sourcing `el` from the cache instead of `existingByKey`. Recursion makes
      // this correct at every depth: a nested container child also takes this branch (or the
      // leaf fast path) and re-records ITS OWN descendants in turn. Falls through to the
      // shared CHANGED/NEW bookkeeping below like every other non-fast-path branch -- a
      // reference-skipped container still counts as "touched" (it was revisited/re-patched,
      // even though nothing in its own content actually changed -- a touched()-count trade-off).
      el = cached.el;
      reconcileBlockInto(el, b, map, undefined, prev, nodeMap, counters, byType);
      nodeMap.set(b, { el, entry: map.blocks.get(el)! });
      counters.touched++;
    } else {
      const existing = existingByKey.get(key);
      if (existing) {
        if (drawnFrom(existing, b.blockType, b.attrs, byType)) {
          el = existing;
          reconcileBlockInto(el, b, map, undefined, prev, nodeMap, counters, byType);
        } else {
          // Matched id, but the block's type or the attributes its view is handed changed (a
          // turnInto, a checked task), so the block's OWN element is replaced. But the projection's
          // containment rules allow a container to retag while its children stay validly nested (e.g. blockquote/list-item
          // both accept a paragraph child), so any descendants of `existing` may be unchanged and
          // must NOT be recreated along with it. Reuse `existing`'s own children as the match pool
          // for the new element's children, same as the normal reconcile path, instead of
          // rendering the whole subtree fresh via renderBlock. Its own text nodes and island shells
          // move into the new element first, so captureInline reuses them and a caret's text node
          // survives; read against the old element's text host. The view's own nodes and the
          // wrappers stay behind with it.
          el = blockElement(b.blockType, b.attrs, b.id, byType);
          setBlockIdentity(el, b.id);
          const { blockChildren: oldChildren, textNodes, islands } = partitionChildren(existing, hostOf(existing));
          el.append(...textNodes, ...islands.values());
          // `existing` is being detached here (mid-loop, after the cursor was already
          // established), so if it WAS the cursor, the cursor reference must be advanced
          // first — `.remove()` nulls out a node's sibling pointers, and inserting relative
          // to an already-detached node would throw.
          if (existing === cursor) cursor = seq.next(existing);
          existing.remove();
          counters.gone.push(existing);
          reconcileBlockInto(el, b, map, oldChildren, prev, nodeMap, counters, byType);
        }
      } else {
        // No existing element for this id at all: nothing to reuse. `renderBlock` records the
        // whole fresh subtree into `nodeMap` as it builds it, descendants included, so every block
        // inside it is a reference-skip candidate on the very next pass. It used to record only
        // this block, on the reasoning that descendants would become candidates "once the
        // projector's cache has had a chance to hand back stable BlockNode objects on some later
        // call" -- the projector needs no such chance, and the missing entries cost a whole-
        // container rebuild on the first keystroke after mount. Gate 1d.
        el = renderBlock(b, map, byType, nodeMap);
      }
      // CHANGED / NEW: record the freshly-built entry and count the touch. map.blocks.get(el)
      // is guaranteed set by this point — every branch above sets it (reconcileBlockInto sets it
      // after recursing into children; renderBlock sets it for the whole fresh subtree).
      nodeMap.set(b, { el, entry: map.blocks.get(el)! });
      counters.touched++;
    }
    // MINIMAL MOVE: if `el` is already sitting at the cursor position, it's already
    // correctly placed — leave it untouched (just advance the cursor past it). Otherwise
    // it's out of order (or brand-new/detached) and must be moved/inserted via
    // `insertBefore` (append, when `cursor` is null); a plain `insertBefore(el, cursor)`
    // when `el === cursor` would still be a no-op per the DOM spec, but skipping it avoids
    // even that redundant remove-then-insert cycle.
    if (el === cursor) {
      cursor = seq.next(cursor);
    } else {
      seq.place(el, last, cursor);
    }
    last = el;
    span?.placed.push(el);
  }
};

// `prev` is the PREVIOUS generation's NodeMap (undefined on first mount, or whenever the
// caller has no prior generation to compare against — everything renders fresh in that case,
// so `touched === ` the total block count and `removed === 0`). Builds and returns a brand-new
// NodeMap every call: the caller is responsible for discarding its old reference after passing
// it in as `prev` for the next call, keeping exactly two generations alive at once.
export const reconcile = (
  root: HTMLElement,
  tree: ProjTree,
  prev?: NodeMap,
  opts?: { views?: readonly View[] | undefined },
): ReturnType<typeof reconcileWith> => reconcileWith(root, tree, prev, viewsByType(opts?.views));

// `reconcile` with the views already found by type, so a mount finds them once.
export const reconcileWith = (
  root: HTMLElement,
  tree: ProjTree,
  prev: NodeMap | undefined,
  byType: ViewsByType,
): { offsetMap: OffsetMap; nodeMap: NodeMap; touched: number; removed: number } => {
  const { drawn, touched, removed } = drawAll(root, tree, prev, byType);
  return { offsetMap: drawn.offsetMap, nodeMap: drawn.nodeMap, touched, removed };
};

// What `redraw` keeps between passes: the last tree's root children, the element drawn for
// each, in the same order, and the maps.
export interface Drawn {
  readonly children: readonly ProjChild[];
  readonly els: readonly HTMLElement[];
  readonly offsetMap: OffsetMap;
  readonly nodeMap: NodeMap;
}

type Redrawn = { drawn: Drawn; touched: number; removed: number };

// Grouped, the blocks already drawn are found inside the groups as well as directly under the root
// (where the browser may have left one), and every group is tidied after.
const drawAll = (root: HTMLElement, tree: ProjTree, prev: NodeMap | undefined, byType: ViewsByType, groups?: GroupPass): Redrawn => {
  const offsetMap = newOffsetMap();
  const nodeMap: NodeMap = new Map();
  const counters: Counters = { touched: 0, removed: 0, gone: [] };
  const placed: HTMLElement[] = [];
  const existing = partitionChildren(root).blockChildren;
  if (groups) for (const g of kidsOf(root)) if (isGroup(g)) for (const [key, el] of partitionChildren(g).blockChildren) existing.set(key, el);
  reconcileChildren(root, tree.children, existing, offsetMap, prev, nodeMap, counters, byType, { after: null, end: null, base: 0, placed }, groups && groupSeq(root, groups.size));
  if (groups) tidy(root, null, null, groups);
  return { drawn: { children: tree.children, els: placed, offsetMap, nodeMap }, touched: counters.touched, removed: counters.removed };
};

const forget = (nodeMap: NodeMap, c: ProjChild): void => {
  if (c.kind === "block") nodeMap.delete(c);
  for (const child of c.children) forget(nodeMap, child);
};

// `reconcile` for a host that keeps its state: redraws only the run of root children that differ
// by reference from `last`'s, the state the previous pass left (a typed key: one; Enter: two).
// Every root child before and after that run is the same BlockNode as last pass, drawn by the
// same element at the same place, so its element, entries and node-map entries stand; the run is
// reconciled by the same code as a whole pass, starting after the element before it. The run's
// old nodes then leave the node map and its new ones enter it, and every element the pass took
// out of the DOM, and is not back in it, leaves the offset map.
//
// `whole` (or no `last`) draws everything as `reconcile` does, reusing `last`'s elements: the
// caller asks for it when the DOM may no longer be what the last pass left (the browser changed
// its structure), since nothing outside the run is looked at here.
//
// `groups` draws the root's blocks inside groups (groups.ts); a pass tidies only the groups from
// the one before its run to the one after it.
export const redraw = (root: HTMLElement, tree: ProjTree, last: Drawn | undefined, byType: ViewsByType, whole = false, groups?: GroupPass): Redrawn => {
  if (last === undefined || whole) return drawAll(root, tree, last?.nodeMap, byType, groups);
  const { children: old, els, offsetMap, nodeMap } = last;
  const next = tree.children;
  const shorter = Math.min(old.length, next.length);
  let p = 0;
  while (p < shorter && old[p] === next[p]) p++;
  let s = 0;
  while (s < shorter - p && old[old.length - 1 - s] === next[next.length - 1 - s]) s++;
  const oldEnd = old.length - s;
  const existing = new Map<string, HTMLElement>();
  for (let i = p; i < oldEnd; i++) existing.set(els[i]!.getAttribute("data-z") ?? els[i]!.getAttribute("data-z-shadow")!, els[i]!);
  const counters: Counters = { touched: 0, removed: 0, gone: [] };
  const placed: HTMLElement[] = [];
  const fresh: NodeMap = new Map();
  const after = els[p - 1] ?? null, end = els[oldEnd] ?? null;
  reconcileChildren(root, next.slice(p, next.length - s), existing, offsetMap, nodeMap, fresh, counters, byType, { after, end, base: p, placed }, groups && groupSeq(root, groups.size));
  if (groups) tidy(root, after?.parentNode ?? null, end?.parentNode ?? null, groups);
  for (let i = p; i < oldEnd; i++) forget(nodeMap, old[i]!);
  for (const [b, v] of fresh) nodeMap.set(b, v);
  for (const el of counters.gone) {
    for (const gone of [el, ...el.querySelectorAll<HTMLElement>("[data-z]")]) if (!root.contains(gone)) dropEntry(offsetMap, gone);
  }
  return {
    drawn: { children: next, els: els.slice(0, p).concat(placed, els.slice(oldEnd)), offsetMap, nodeMap },
    touched: counters.touched,
    removed: counters.removed,
  };
};
