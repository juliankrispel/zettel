import type { Doc, PositionId } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";

export interface OffsetMap { blocks: Map<HTMLElement, { markerId: PositionId; inlines: { node: Node; len: number }[] }> }

const TAGS: Record<string, string> = { paragraph: "p", heading: "h1", "list-item": "li", blockquote: "blockquote", list: "ul" };
export const blockTag = (blockType: string): string => TAGS[blockType] ?? "p";

// Builds fresh inline (text/placeholder) DOM nodes for `b.inline`, appending them to `el`
// along with the caret-filler <br> when the block is a childless leaf with no own text.
// Returns the (node,len) capture read into the block's OffsetMap entry. Shared by render.ts
// and reconcile.ts so the OffsetMap shape is identical regardless of which one built it.
//
// Deliberately does NOT touch `map` itself: callers must call `map.blocks.set(el, ...)` only
// AFTER recursing into `b.children` (see findBlock in selection.ts, which relies on map.blocks
// iterating in post-order — every child block's entry before its parent's — to resolve a DOM
// node to its deepest containing block without extra depth-tracking).
export const captureInline = (el: HTMLElement, b: BlockNode): { node: Node; len: number }[] => {
  const inlines: { node: Node; len: number }[] = [];
  let anyText = false;
  for (const inl of b.inline) {
    if (inl.kind === "text") { const t = document.createTextNode(inl.text); el.appendChild(t); inlines.push({ node: t, len: inl.text.length }); anyText = anyText || inl.text.length > 0; }
    // inline-object / island: tracer prose-only — render a placeholder text node (islands are M4)
    else { const t = document.createTextNode("￼"); el.appendChild(t); inlines.push({ node: t, len: 1 }); anyText = true; }
  }
  // Caret filler only for a leaf block with no own text: a container (has children)
  // gets no <br>, since a real child block element exists for the caret to land on.
  if (!anyText && b.children.length === 0) el.appendChild(document.createElement("br"));
  return inlines;
};

// Fully renders a fresh element for `b` (and its children) with no reuse. Exported so
// reconcile.ts can build brand-new subtrees (inserted blocks, or a block whose tag changed)
// the same way render.ts does, keeping the two code paths identical.
export const renderBlock = (b: BlockNode, map: OffsetMap): HTMLElement => {
  const el = document.createElement(blockTag(b.blockType));
  el.setAttribute("data-z", `${b.id.agent}:${b.id.counter}`);
  const inlines = captureInline(el, b);
  for (const child of b.children) el.appendChild(renderBlock(child, map));
  map.blocks.set(el, { markerId: b.id, inlines });
  return el;
};

export const render = (_doc: Doc, tree: ProjTree): { root: HTMLElement; map: OffsetMap } => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  const map: OffsetMap = { blocks: new Map() };
  for (const b of tree.children) root.appendChild(renderBlock(b, map));
  return { root, map };
};
