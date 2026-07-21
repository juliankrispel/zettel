import type { Doc, PositionId, Attrs } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";

// Named so reconcile.ts's NodeMap (BlockNode -> { el, entry }) can reference the exact same
// per-block entry shape without duplicating it structurally.
export interface OffsetMapEntry { markerId: PositionId; inlines: { node: Node; len: number }[] }
export interface OffsetMap { blocks: Map<HTMLElement, OffsetMapEntry> }

const TAGS: Record<string, string> = { paragraph: "p", heading: "h1", "list-item": "li", blockquote: "blockquote", list: "ul" };
export const blockTag = (blockType: string): string => TAGS[blockType] ?? "p";

// The single source of truth for the `data-z` key format, shared by render.ts (which writes
// it) and reconcile.ts (which both writes and reads it to match blocks across reconciles).
export const zid = (id: PositionId): string => `${id.agent}:${id.counter}`;

// Canonical inline-mark nesting: OUTER first. strong wraps em.
const MARK_TAGS: readonly (readonly [attr: string, tag: string])[] = [["bold", "strong"], ["italic", "em"]];

// Wraps `textNode` in fresh mark elements per `attrs`, canonically nested (strong outside
// em). Returns the outermost wrapper, or the bare `textNode` itself when no marks apply.
const wrapByAttrs = (textNode: Text, attrs: Attrs): Node => {
  let node: Node = textNode;
  for (let i = MARK_TAGS.length - 1; i >= 0; i--) { // innermost first, so the last (i=0) wrap is outermost
    const [attr, tag] = MARK_TAGS[i]!;
    if (attrs[attr] === true) {
      const w = document.createElement(tag);
      w.appendChild(node);
      node = w;
    }
  }
  return node;
};

// Builds the inline (text/placeholder) DOM nodes for `b.inline` into `el`, along with the
// caret-filler <br> when the block is a childless leaf with no own text. Returns the
// (node,len) capture read into the block's OffsetMap entry. Shared by render.ts's create path
// and reconcile.ts's patch path so the OffsetMap shape is identical regardless of which one
// built it.
//
// `existing`, when given, lets a patch reuse the block's PREVIOUS text nodes and <br>
// positionally (updating `.data` only where it differs) instead of always creating fresh
// ones — this is what lets reconcile preserve inline-node identity across a text-only edit.
// Omit it (render's create path, and reconcile's tag-change path building a brand-new
// element) to always create fresh nodes.
//
// Deliberately does NOT touch `map` itself: callers must call `map.blocks.set(el, ...)` only
// AFTER recursing into `b.children` (see findBlock in selection.ts, which relies on map.blocks
// iterating in post-order — every child block's entry before its parent's — to resolve a DOM
// node to its deepest containing block without extra depth-tracking).
export const captureInline = (
  el: HTMLElement,
  b: BlockNode,
  existing?: { readonly texts: readonly Text[]; readonly br: HTMLBRElement | undefined },
): { node: Node; len: number }[] => {
  const existingTexts = existing?.texts ?? [];
  const inlines: { node: Node; len: number }[] = [];
  let anyText = false;
  for (let i = 0; i < b.inline.length; i++) {
    const inl = b.inline[i]!;
    // inline-object / island: tracer prose-only — render a placeholder text node (islands are M4)
    const target = inl.kind === "text" ? inl.text : "￼";
    const node = existingTexts[i] ?? document.createTextNode(target);
    if (node.data !== target) node.data = target;
    // Wrap by attrs (bold->strong, italic->em, canonically nested); bare text node when
    // unmarked. Re-wrapped fresh every time — the wrapper is cheap; the TEXT node identity
    // (recorded below) is what selection needs preserved across reconcile.
    el.appendChild(inl.kind === "text" ? wrapByAttrs(node, inl.attrs) : node);
    inlines.push({ node, len: target.length });
    anyText = anyText || target.length > 0;
  }
  for (let i = b.inline.length; i < existingTexts.length; i++) existingTexts[i]!.remove();

  // Caret filler only for a leaf block with no own text: a container (has children)
  // gets no <br>, since a real child block element exists for the caret to land on.
  const needsBr = !anyText && b.children.length === 0;
  if (needsBr) el.appendChild(existing?.br ?? document.createElement("br"));
  else if (existing?.br) existing.br.remove();

  return inlines;
};

// Fully renders a fresh element for `b` (and its children) with no reuse. Exported so
// reconcile.ts can build brand-new subtrees (inserted blocks) the same way render.ts does,
// keeping the two code paths identical.
export const renderBlock = (b: BlockNode, map: OffsetMap): HTMLElement => {
  const el = document.createElement(blockTag(b.blockType));
  el.setAttribute("data-z", zid(b.id));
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
