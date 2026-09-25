import type { ProjTree, BlockNode, ChildNode as ProjChild } from "@zettel/projection";
import type { Doc } from "@zettel/model";
import { blockTag, captureInline, CARD_PART_ATTR, decorateQuestion, inlineHostForBlock, renderBlock, renderShadow, setBlockIdentity, shadowKey, syncOrderedListStart, zid, type OffsetMap, type OffsetMapEntry } from "./render.js";

// Two-generation node map: BlockNode (the projector's own object identity) -> the element +
// offset entry it produced. `reconcile` builds a FRESH one every call and hands it back; the
// caller (mount) threads it in as next call's `prev` and drops the old reference. Nothing here
// ever accumulates across generations -- only "previous" and "current" exist at once. A
// persistent map would pin every historical ProjTree's BlockNodes (and their DOM elements)
// alive forever, the History-depth retention leak reborn in the view.
export type NodeMap = Map<BlockNode, { el: HTMLElement; entry: OffsetMapEntry }>;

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
  else for (const child of Array.from(node.childNodes)) collectInlineTextNodes(child, out);
};

const partitionChildren = (el: HTMLElement, inlineHost: HTMLElement = el): { blockChildren: Map<string, HTMLElement>; textNodes: Text[]; br: HTMLBRElement | undefined; staleInlineNodes: ChildNode[]; islands: Map<string, HTMLElement> } => {
  const blockChildren = new Map<string, HTMLElement>();
  const textNodes: Text[] = [];
  const staleInlineNodes: ChildNode[] = [];
  const islands = new Map<string, HTMLElement>();
  let br: HTMLBRElement | undefined;
  const nodes = inlineHost === el
    ? Array.from(el.childNodes)
    : [...Array.from(el.childNodes).filter((node) => node !== inlineHost), ...Array.from(inlineHost.childNodes)];
  for (const node of nodes) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const key = (node as Element).getAttribute("data-z");
      if (key !== null) {
        blockChildren.set(key, node as HTMLElement);
        continue;
      }
      // A shadow container (render.ts's renderShadow) is a real element with no record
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
        // (cell hosts + their content) is NEVER reconciled here -- Task 6's binding owns it.
        islands.set(islandKey, node as HTMLElement);
        continue;
      }
      // Question-card decoration (Task 5/fix round 1): render.ts's decorateQuestion owns the
      // asked/ruled/recommended-label spans and the option tap button ENTIRELY -- it is called
      // again below, AFTER this function's caller finishes rebuilding inline content and
      // recursing into children (reconcileBlockInto), and it clears/rebuilds these nodes
      // itself. They must NOT be walked by collectInlineTextNodes like the generic "mark
      // wrapper" branch below would: unlike a checkbox (a void element with no text to steal),
      // the recommended-label and asked/ruled spans carry real text ("Recommended", "Asked by
      // ..."), and collectInlineTextNodes would harvest that text node into `textNodes` for
      // captureInline to reuse POSITIONALLY as if it were the block's own inline content --
      // silently overwriting it in place while the block's ACTUAL previous text node goes
      // unconsumed and is removed (render.ts's captureInline, the `for (let i = ti; ...)`
      // cleanup) -- exactly the kind of live-caret/Selection corruption this file's other
      // comments (MINIMAL-MOVE, the reference-skip fast path) already treat as critical.
      if ((node as Element).hasAttribute(CARD_PART_ATTR)) continue;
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

const directTaskCheckbox = (el: HTMLElement): HTMLInputElement | undefined => {
  for (const child of Array.from(el.childNodes)) {
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      (child as Element).tagName === "INPUT" &&
      (child as Element).getAttribute("data-z-task-checkbox") === "true"
    ) return child as HTMLInputElement;
  }
  return undefined;
};

const refreshTaskCheckbox = (el: HTMLElement, b: BlockNode): boolean => {
  const checked = b.blockType === "list-item" ? b.checked : undefined;
  const box = directTaskCheckbox(el);
  if (checked === undefined) {
    el.classList.remove("z-task-list-item");
    el.removeAttribute("data-z-checked");
    return box === undefined;
  }
  if (box === undefined) return false;
  el.classList.add("z-task-list-item");
  el.setAttribute("data-z-checked", String(checked));
  box.checked = checked;
  box.toggleAttribute("checked", checked);
  box.setAttribute("aria-label", checked ? "Mark task incomplete" : "Mark task complete");
  return true;
};

// Patches `el` in place so its inline text/placeholder content and caret filler match `b`,
// reusing existing text nodes positionally and updating `.data` only where it differs. Then
// recurses into `b.children` via reconcileChildren, matched against `existingBlockChildren`
// (defaults to `el`'s own keyed children — the normal same-tag-reuse case). Callers that just
// created `el` fresh because the block's OWN tag changed pass the OLD element's keyed children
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
  counters: { touched: number; removed: number },
  doc?: Doc,
): void => {
  syncOrderedListStart(el, b, doc);
  const inlineHost = inlineHostForBlock(el, b);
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
  // regression 018c4b3's MINIMAL-MOVE guarantee exists to prevent. Ordering is fixed up AFTER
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
  const inlines = captureInline(inlineHost, b, doc, { texts: textNodes, br, islands });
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
    for (const node of Array.from(el.childNodes)) {
      const isBlockChild = node.nodeType === Node.ELEMENT_NODE
        && ((node as Element).hasAttribute("data-z") || (node as Element).hasAttribute("data-z-shadow"));
      if (isBlockChild) continue;
      // firstBlockChildEl FOLLOWS this node => the node already precedes the block children.
      if (node.compareDocumentPosition(firstBlockChildEl) & Node.DOCUMENT_POSITION_FOLLOWING) continue;
      el.insertBefore(node, firstBlockChildEl);
    }
  }

  // Recurse into children BEFORE recording this block's own map entry: map.blocks must
  // iterate in post-order (children before their parent) — see the note on captureInline
  // in render.ts and findBlock in selection.ts, which relies on that order.
  reconcileChildren(el, b.children, blockChildren, map, prev, nodeMap, counters, doc);
  // Question cards (fix round 1, Finding 1): renderBlock's ONLY call to decorateQuestion was
  // construction-only -- this patch path (every reconcile after the first render) never called
  // it at all, so a card was destroyed by the first reconcile and never rebuilt. Called here,
  // in the SAME position renderBlock calls it (after children are in place, so option elements
  // exist for decorateQuestion to find via findByZid; before this block's own map entry is
  // recorded). `doc` optional exactly like renderBlock's call -- see decorateQuestion's own
  // comment on the islandRenderCtx seam.
  if (doc !== undefined) decorateQuestion(el, b, doc);
  map.blocks.set(el, { markerId: b.id, inlines });
};

// Reconciles `parentEl`'s block-element children against `blocks` (in projected order), given
// `existingByKey` (data-z -> element) captured from parentEl before this call. For each
// projected block `b`, first tries the REFERENCE-SKIP fast path: if the projector returned the
// SAME BlockNode object as last generation (`prev?.get(b)` hits), this block's whole projection
// is unchanged, so its element + offset entry are reused verbatim with no content patch, and
// `counters.touched` is NOT incremented (the whole point — an unchanged block costs only the
// pointer comparison, not a DOM patch). Only nested subtree-skip is deferred (M3.1c): a block
// that DOES take the slow path still recurses into its own children via reconcileBlockInto,
// so an unchanged child of a changed parent can still hit the fast path on its own.
//
// Otherwise (changed or brand-new block) falls to the pre-existing data-z structural path:
// reuse-by-tag / replace-on-tag-change / create-fresh; matched or created blocks are reused
// (same tag) or replaced (tag changed, e.g. turnInto); new blocks are freshly rendered; leftover
// unmatched elements are removed (`counters.removed++`). All kept/created elements are placed
// in projected order via a MINIMAL-MOVE cursor over parentEl's live children (see `cursor`
// below): an element already sitting at the cursor position is left exactly where it is —
// `appendChild`/`insertBefore` of an already-attached node is a remove-then-insert per the DOM
// "insert" algorithm, which resets any live Selection/Range anchored inside it even when its
// final position doesn't change. Only elements that are genuinely out of order, or newly
// created, get moved/inserted, so untouched elements keep their node identity AND their live
// DOM position when siblings are inserted/removed/reordered.
const reconcileChildren = (
  parentEl: HTMLElement,
  blocks: readonly ProjChild[],
  existingByKey: Map<string, HTMLElement>,
  map: OffsetMap,
  prev: NodeMap | undefined,
  nodeMap: NodeMap,
  counters: { touched: number; removed: number },
  doc?: Doc,
): void => {
  // Remove stale (no-longer-projected) keyed elements FIRST, before placement, so the
  // cursor walk below only ever encounters block-children that are actually going to
  // survive this reconcile — a removed block never occupies a cursor slot that would
  // otherwise force an untouched later sibling to move around it.
  // A shadow's MEMBERS count as used at this level too. A block that becomes root-invalid
  // (e.g. retagged to `list-item`) is newly enclosed, so its element is still sitting here
  // at the parent level while the projection now nests it one deeper. Without this its
  // element would be swept as stale and the whole subtree — carets included — rebuilt.
  const used = new Set<string>();
  blocks.forEach((b, i) => {
    if (b.kind !== "shadow") { used.add(zid(b.id)); return; }
    used.add(shadowKey(b, i));
    for (const c of b.children) used.add(zid(c.id));
  });
  for (const [key, el] of existingByKey) {
    if (!used.has(key)) {
      el.remove();
      counters.removed++;
    }
  }

  // The moving cursor: the child of parentEl that the NEXT placed block should end up before
  // (or immediately equal to, in the no-op case). Starts at parentEl's first keyed
  // block-child (skipping any leading inline text/<br> nodes, which are this block's OWN
  // content and always precede its child blocks — see captureInline/renderBlock) and only
  // ever advances forward, since every block placed this call is finalized in order.
  let cursor: ChildNode | null = parentEl.firstChild;
  while (cursor && !(cursor.nodeType === Node.ELEMENT_NODE && ((cursor as Element).hasAttribute("data-z") || (cursor as Element).hasAttribute("data-z-shadow")))) {
    cursor = cursor.nextSibling;
  }
  for (const [blockIndex, b] of blocks.entries()) {
    // SHADOW: a projection-synthesized container (no record identity, never in the
    // OffsetMap). Reuse its element when the tag still matches, then reconcile its REAL
    // block children into it exactly as any other parent — so the items inside a repaired
    // list keep their element identity, and their carets, across edits.
    if (b.kind === "shadow") {
      const skey = shadowKey(b, blockIndex);
      const found = existingByKey.get(skey);
      let sel: HTMLElement;
      if (found && found.tagName.toLowerCase() === blockTag(b.blockType)) {
        sel = found;
      } else {
        if (found) { if (found === cursor) cursor = found.nextSibling; found.remove(); }
        sel = renderShadow({ ...b, children: [] }, map, blockIndex, doc);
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
      reconcileChildren(sel, b.children, pool, map, prev, nodeMap, counters, doc);
      counters.touched++;
      if (sel === cursor) {
        cursor = cursor.nextSibling;
      } else {
        // An adopted element may have BEEN the cursor; it now lives inside `sel`, so the
        // cursor no longer marks a position in parentEl. Fall back to appending — every
        // later sibling appends in projected order too, so ordering stays correct.
        if (cursor && cursor.parentNode !== parentEl) cursor = null;
        parentEl.insertBefore(sel, cursor);
      }
      continue;
    }
    const key = zid(b.id);

    const cached = prev?.get(b);
    let el: HTMLElement;
    if (cached && b.children.length === 0 && refreshTaskCheckbox(cached.el, b)) {
      // FAST PATH: a reference-skipped LEAF block (no descendants to lose) -- reuse the exact
      // element + offset entry from last generation verbatim, and carry the cache entry forward
      // into the NEW generation's nodeMap so a later reconcile can still hit it as long as the
      // projector keeps handing back this same BlockNode object. Safe ONLY for a leaf: `map` is
      // a FRESH OffsetMap built from scratch every `reconcile` call (see the file header), so
      // this is the only branch that copies an entry across generations rather than recording
      // one afresh -- and a leaf's single entry is its ENTIRE contribution to the map.
      el = cached.el;
      map.blocks.set(el, cached.entry);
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
      // even though nothing in its own content actually changed; see the report for the
      // resulting touched()-count trade-off).
      el = cached.el;
      reconcileBlockInto(el, b, map, undefined, prev, nodeMap, counters, doc);
      nodeMap.set(b, { el, entry: map.blocks.get(el)! });
      counters.touched++;
    } else {
      const existing = existingByKey.get(key);
      if (existing && existing.tagName.toLowerCase() === blockTag(b.blockType)) {
        el = existing;
        reconcileBlockInto(el, b, map, undefined, prev, nodeMap, counters, doc);
      } else if (existing) {
        // Matched id, but blockType (hence tag) changed: a tag change requires a new element
        // (the DOM has no way to change an element's tagName in place), so the block's OWN
        // identity is legitimately lost. But the projection's containment rules allow a
        // container to retag while its children stay validly nested (e.g. blockquote/list-item
        // both accept a paragraph child), so any descendants of `existing` may be unchanged and
        // must NOT be recreated along with it. Reuse `existing`'s own children as the match pool
        // for the new element's children, same as the normal reconcile path, instead of
        // rendering the whole subtree fresh via renderBlock.
        el = document.createElement(blockTag(b.blockType));
        setBlockIdentity(el, b.id);
        const { blockChildren: oldChildren } = partitionChildren(existing);
        // `existing` is being detached here (mid-loop, after the cursor was already
        // established), so if it WAS the cursor, the cursor reference must be advanced
        // first — `.remove()` nulls out a node's sibling pointers, and inserting relative
        // to an already-detached node would throw.
        if (existing === cursor) cursor = existing.nextSibling;
        existing.remove();
        reconcileBlockInto(el, b, map, oldChildren, prev, nodeMap, counters, doc);
      } else {
        // No existing element for this id at all: nothing to reuse. `renderBlock` records the
        // whole fresh subtree into `nodeMap` as it builds it, descendants included, so every block
        // inside it is a reference-skip candidate on the very next pass. It used to record only
        // this block, on the reasoning that descendants would become candidates "once the
        // projector's cache has had a chance to hand back stable BlockNode objects on some later
        // call" -- the projector needs no such chance, and the missing entries cost a whole-
        // container rebuild on the first keystroke after mount. Gate 1d.
        el = renderBlock(b, map, doc, nodeMap);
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
      cursor = cursor.nextSibling;
    } else {
      parentEl.insertBefore(el, cursor);
    }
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
  doc?: Doc,
): { offsetMap: OffsetMap; nodeMap: NodeMap; touched: number; removed: number } => {
  const map: OffsetMap = { blocks: new Map() };
  const nodeMap: NodeMap = new Map();
  const counters = { touched: 0, removed: 0 };
  const { blockChildren } = partitionChildren(root);
  reconcileChildren(root, tree.children, blockChildren, map, prev, nodeMap, counters, doc);
  return { offsetMap: map, nodeMap, touched: counters.touched, removed: counters.removed };
};
