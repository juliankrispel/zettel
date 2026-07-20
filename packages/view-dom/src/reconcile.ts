import type { Doc, PositionId } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";
import { blockTag, renderBlock, type OffsetMap } from "./render.js";

const zid = (id: PositionId): string => `${id.agent}:${id.counter}`;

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

// Patches `el` (an already-matched, same-tag element) in place so its inline text/placeholder
// content and caret filler match `b`, reusing existing text nodes positionally and updating
// `.data` only where it differs. Then recurses into `b.children` via reconcileChildren.
const reconcileBlockInto = (el: HTMLElement, b: BlockNode, map: OffsetMap): void => {
  const { blockChildren, textNodes, br } = partitionChildren(el);

  const targetTexts = b.inline.map((inl) => (inl.kind === "text" ? inl.text : "￼"));
  const anyText = targetTexts.some((t) => t.length > 0);
  const needsBr = !anyText && b.children.length === 0;

  const inlines: { node: Node; len: number }[] = [];
  for (let i = 0; i < targetTexts.length; i++) {
    const target = targetTexts[i]!;
    const existing = textNodes[i];
    const node = existing ?? document.createTextNode(target);
    if (node.data !== target) node.data = target;
    el.appendChild(node);
    inlines.push({ node, len: target.length });
  }
  for (let i = targetTexts.length; i < textNodes.length; i++) textNodes[i]!.remove();

  if (needsBr) el.appendChild(br ?? document.createElement("br"));
  else if (br) br.remove();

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
    } else {
      // No existing element for this id, or its blockType (hence tag) changed: a tag change
      // requires a new element (the DOM has no way to change an element's tagName in place),
      // so this is the one case where a matched id does NOT preserve node identity.
      if (existing) existing.remove();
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
