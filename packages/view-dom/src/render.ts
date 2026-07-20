import type { Doc, PositionId } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";

export interface OffsetMap { blocks: Map<HTMLElement, { markerId: PositionId; inlines: { node: Node; len: number }[] }> }

const TAGS: Record<string, string> = { paragraph: "p", heading: "h1", "list-item": "li", blockquote: "blockquote", list: "ul" };
export const blockTag = (blockType: string): string => TAGS[blockType] ?? "p";

const renderBlock = (b: BlockNode, map: OffsetMap): HTMLElement => {
  const el = document.createElement(blockTag(b.blockType));
  el.setAttribute("data-z", `${b.id.agent}:${b.id.counter}`);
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
