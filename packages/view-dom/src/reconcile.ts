import type { Doc } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";
import { blockTag, captureInline, renderBlock, zid, type OffsetMap } from "./render.js";

// Splits an element's current children into (a) keyed block-child elements, indexed by their
// data-z, and (b) everything else (the block's own inline text/placeholder nodes plus an
// optional caret-filler <br>). Block-child elements are always the elements carrying data-z;
// nothing else in the tree does.
const partitionChildren = (el: HTMLElement): { blockChildren: Map<string, HTMLElement>; textNodes: Text[]; br: HTMLBRElement | undefined } => {
  const blockChildren = new Map<string, HTMLElement>();
  const textNodes: Text[] = [];
  let br: HTMLBRElement | undefined;
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const key = (node as Element).getAttribute("data-z");
      if (key !== null) blockChildren.set(key, node as HTMLElement);
      else if ((node as Element).tagName === "BR") br = node as HTMLBRElement;
    } else if (node.nodeType === Node.TEXT_NODE) {
      textNodes.push(node as Text);
    }
  }
  return { blockChildren, textNodes, br };
};

// Patches `el` in place so its inline text/placeholder content and caret filler match `b`,
// reusing existing text nodes positionally and updating `.data` only where it differs. Then
// recurses into `b.children` via reconcileChildren, matched against `existingBlockChildren`
// (defaults to `el`'s own keyed children — the normal same-tag-reuse case). Callers that just
// created `el` fresh because the block's OWN tag changed pass the OLD element's keyed children
// instead, so descendants whose id/blockType didn't change are moved into the new element
// rather than recreated (appendChild of an already-attached node relocates it in place).
const reconcileBlockInto = (el: HTMLElement, b: BlockNode, map: OffsetMap, existingBlockChildren?: Map<string, HTMLElement>): void => {
  const { blockChildren: ownBlockChildren, textNodes, br } = partitionChildren(el);
  const blockChildren = existingBlockChildren ?? ownBlockChildren;

  // Same inline-capture logic render.ts's create path uses, just fed this block's PREVIOUS
  // text/br nodes so it patches them in place instead of always creating fresh ones.
  const inlines = captureInline(el, b, { texts: textNodes, br });

  // Recurse into children BEFORE recording this block's own map entry: map.blocks must
  // iterate in post-order (children before their parent) — see the note on captureInline
  // in render.ts and findBlock in selection.ts, which relies on that order.
  reconcileChildren(el, b.children, blockChildren, map);
  map.blocks.set(el, { markerId: b.id, inlines });
};

// Reconciles `parentEl`'s block-element children against `blocks` (in projected order), given
// `existingByKey` (data-z -> element) captured from parentEl before this call. Matched blocks
// are reused (same tag) or replaced (tag changed, e.g. turnInto); new blocks are freshly
// rendered; leftover unmatched elements are removed. All kept/created elements are appended in
// projected order — appendChild on an already-attached node relocates it without recreating it,
// so untouched elements keep their node identity even when siblings are inserted/removed/reordered.
const reconcileChildren = (parentEl: HTMLElement, blocks: readonly BlockNode[], existingByKey: Map<string, HTMLElement>, map: OffsetMap): void => {
  const used = new Set<string>();
  for (const b of blocks) {
    const key = zid(b.id);
    used.add(key);
    const existing = existingByKey.get(key);
    let el: HTMLElement;
    if (existing && existing.tagName.toLowerCase() === blockTag(b.blockType)) {
      el = existing;
      reconcileBlockInto(el, b, map);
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
      el.setAttribute("data-z", key);
      const { blockChildren: oldChildren } = partitionChildren(existing);
      existing.remove();
      reconcileBlockInto(el, b, map, oldChildren);
    } else {
      // No existing element for this id at all: nothing to reuse.
      el = renderBlock(b, map);
    }
    parentEl.appendChild(el);
  }
  for (const [key, el] of existingByKey) {
    if (!used.has(key)) el.remove();
  }
};

export const reconcile = (root: HTMLElement, _doc: Doc, tree: ProjTree): OffsetMap => {
  const map: OffsetMap = { blocks: new Map() };
  const { blockChildren } = partitionChildren(root);
  reconcileChildren(root, tree.children, blockChildren, map);
  return map;
};
