import { offsetOf } from "@zettel/model";
import type { Doc, PositionId } from "@zettel/model";
import type { OffsetMap } from "./render.js";

type BlockEntry = { markerId: PositionId; inlines: { node: Node; len: number }[] };

// A block's marker occupies exactly one live position; its own content
// (and, for a container, its first child block) starts immediately after.
const blockStartOffset = (doc: Doc, markerId: PositionId): number => {
  const m = offsetOf(doc, markerId);
  if (m === null) throw new Error(`block marker ${markerId.agent}:${markerId.counter} not in doc`);
  return m + 1;
};

// Find the block that owns `node`. map.blocks iterates in the same order
// render.ts inserted entries: post-order (every child block is set into the
// map before its parent — see render.ts's renderBlock, which recurses into
// b.children and only calls map.blocks.set(el, ...) afterward). That means a
// deeper (nested) block's entry is always visited before any of its
// ancestors', so the first entry whose own inlines directly contain `node`
// is necessarily the deepest match — no extra depth-tracking needed here.
const findBlock = (map: OffsetMap, node: Node): { el: HTMLElement; entry: BlockEntry } => {
  for (const [el, entry] of map.blocks) {
    if (!el.contains(node)) continue;
    const direct = entry.inlines.some((i) => i.node === node || i.node.contains?.(node));
    // A block with no own inlines (empty leaf with a <br> filler, or a
    // container whose content lives entirely in child blocks) matches any
    // node it contains that no deeper block already claimed.
    if (direct || entry.inlines.length === 0) return { el, entry };
  }
  let cur: Node | null = node;
  while (cur) {
    if (cur instanceof HTMLElement && map.blocks.has(cur)) return { el: cur, entry: map.blocks.get(cur)! };
    cur = cur.parentNode;
  }
  throw new Error("no block for DOM node");
};

export const domPointToOffset = (doc: Doc, map: OffsetMap, node: Node, domOffset: number): number => {
  const { el, entry } = findBlock(map, node);
  const start = blockStartOffset(doc, entry.markerId);

  if (node === el) {
    // The caret is addressed to the block element itself rather than one of
    // its inline text nodes -- browsers report this for a collapsed
    // selection landing "before childNodes[domOffset]" (e.g. domOffset 0 at
    // the very start of a non-empty block, or domOffset === childNodes.length
    // at its end). render.ts appends the block's own inline nodes before any
    // child block elements, so domOffset indexes directly into `entry.inlines`
    // for as long as it stays within the block's own content; sum the
    // lengths of the inlines strictly before that index. (This only resolves
    // positions within the block's OWN prose -- not into nested child
    // blocks, out of scope for the tracer's prose-first model.)
    //
    // A CONTAINER block (a "list" wrapping "list-item" children, say) has no
    // own inlines -- its DOM children are child block elements instead. A
    // browser can still report a collapsed caret as (containerEl, domOffset)
    // with domOffset indexing into those children (e.g. "between the first
    // and second <li>"). Resolving that properly means descending into the
    // addressed child, which is deferred to M3.1. Silently falling through
    // to the loop below would cap at entry.inlines.length (0) and return the
    // container's content-start offset for ANY domOffset -- a wrong answer
    // returned with no indication anything went wrong. Fail loudly instead:
    // this is caught by mount's caret-read try/catch, which degrades to a
    // no-op rather than moving the caret to the wrong place.
    if (domOffset > entry.inlines.length) {
      const hasChildBlocks = Array.from(el.children).some((child) => map.blocks.has(child as HTMLElement));
      if (hasChildBlocks) {
        throw new Error(
          `domPointToOffset: caret addressed against a container block element (childIndex ${domOffset}) -- child-descent is M3.1; not supported in the tracer`,
        );
      }
    }
    let acc = start;
    for (let i = 0; i < domOffset && i < entry.inlines.length; i++) acc += entry.inlines[i]!.len;
    return acc;
  }

  // A point addressed to an INLINE-MARK element (a <strong>/<em> wrapper
  // captureInline built around a recorded text node -- not the block itself,
  // and not one of the recorded text nodes directly). Browsers report
  // selection endpoints this way at the edge of a mark, e.g. (strongEl, 0)
  // for "just before the bold text" or (strongEl, 1) for "just after it"
  // (childOffset indexes strongEl.childNodes, which holds exactly one child:
  // either the text node itself, or the next wrapper in, for a
  // multiply-marked run like <strong><em>bi</em></strong>). Unlike the
  // container-BLOCK case above, this is always resolvable: find the
  // contiguous run of recorded inline entries this element wraps (by
  // ancestry, via Node.contains) and resolve domOffset 0 to the start of that
  // run's text, anything greater to its end. `!map.blocks.has(node)` keeps
  // this from ever firing for a child BLOCK element addressed by node
  // identity -- that case is already handled by `node === el` above whenever
  // findBlock resolves a block element to itself.
  if (node instanceof HTMLElement && !map.blocks.has(node)) {
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < entry.inlines.length; i++) {
      if (node.contains(entry.inlines[i]!.node)) {
        if (firstIdx === -1) firstIdx = i;
        lastIdx = i;
      }
    }
    if (firstIdx !== -1) {
      let acc = start;
      for (let i = 0; i < firstIdx; i++) acc += entry.inlines[i]!.len;
      if (domOffset > 0) for (let i = firstIdx; i <= lastIdx; i++) acc += entry.inlines[i]!.len;
      return acc;
    }
  }

  let acc = start;
  for (const inl of entry.inlines) {
    if (inl.node === node) return acc + domOffset;
    acc += inl.len;
  }
  // node is inside this block (findBlock matched it) but isn't one of its
  // tracked inlines and isn't the block element -- defensive fallback to
  // content start; not reachable from render.ts's output today.
  return acc;
};

export const offsetToDomPoint = (doc: Doc, map: OffsetMap, offset: number): { node: Node; offset: number } => {
  for (const [el, entry] of map.blocks) {
    const start = blockStartOffset(doc, entry.markerId);
    const len = entry.inlines.reduce((n, i) => n + i.len, 0);
    if (offset < start || offset > start + len) continue;
    let rem = offset - start;
    for (const inl of entry.inlines) {
      if (rem <= inl.len) return { node: inl.node, offset: rem };
      rem -= inl.len;
    }
    // Empty block (no inline content: a <br>-filler leaf, or a container
    // whose content is entirely in child blocks): land on the block element
    // itself, right before its first child. This MUST be a node that is
    // actually part of the rendered tree -- returning a freshly-created
    // detached text node here would not be a usable Selection endpoint and
    // would break the round-trip contract.
    return { node: el, offset: 0 };
  }
  throw new Error(`offset ${offset} maps to no block`);
};
