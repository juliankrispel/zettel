import { offsetOf } from "@zettel/model";
import type { Doc, PositionId } from "@zettel/model";
import { hostOf, viewOwned, type OffsetMap, type OffsetMapEntry } from "./render.js";

type BlockEntry = OffsetMapEntry;

// The caret filler render placed in a block's text host: its <br>, after any of the view's own nodes.
const fillerOf = (el: HTMLElement): Element | undefined => [...hostOf(el).children].find((c) => c.tagName === "BR" && !viewOwned.has(c));

// A block's marker occupies exactly one live position; its own content
// (and, for a container, its first child block) starts immediately after.
const blockStartOffset = (doc: Doc, markerId: PositionId): number => {
  const m = offsetOf(doc, markerId);
  if (m === null) throw new Error(`block marker ${markerId.peer}:${markerId.counter} not in doc`);
  return m + 1;
};

// Find the block that owns `node`. map.blocks iterates in the same order
// render.ts inserted entries: post-order (every child block is set into the
// map before its parent — see render.ts's renderBlock, which recurses into
// b.children and only calls map.blocks.set(el, ...) afterward). That means a
// deeper (nested) block's entry is always visited before any of its
// ancestors', so the first entry whose own inlines directly contain `node`
// is necessarily the deepest match — no extra depth-tracking needed here.
//
// Exported (Task 5, gboard-composition): reused directly by mount.ts's
// onCompositionEnd to resolve the composing block WITHOUT a second DOM-node ->
// block-element walker. `range.ts`'s targetRangeToModel does the same job by
// calling domPointToOffset (which calls this internally) rather than
// re-exporting this -- mount.ts needs the ENTRY itself (for blockTextOf/
// blockModelTextOf), not just the resolved offset, so it calls this directly.
export const findBlock = (map: OffsetMap, node: Node): { el: HTMLElement; entry: BlockEntry } => {
  // `node` IS a registered block element (not one of ITS OWN recorded inline
  // nodes, and not necessarily addressed via any inline content at all --
  // e.g. a leaf block's <li> itself, or a container's <ul>). Resolve to it
  // directly. This must run BEFORE the containment scan below: for a block
  // with non-empty own inlines that's nested under a container ancestor
  // (whose own inlines are empty), the scan's `direct` check fails on the
  // block's OWN entry (node is the element, not one of its recorded text
  // nodes) and falls through to match the ANCESTOR's entry instead (empty
  // inlines match ANY contained node unconditionally) -- silently resolving
  // a self-addressed leaf to the wrong (shallower) block. Checking identity
  // first removes the ambiguity entirely, for every registered block
  // (leaf or container), nested or not.
  if (node instanceof HTMLElement && map.blocks.has(node)) return { el: node, entry: map.blocks.get(node)! };
  for (const [el, entry] of map.blocks) {
    if (!el.contains(node)) continue;
    // A selection can address the mark wrapper itself (e.g. selectNodeContents(link)).
    // Claim its text's block before an empty list container can claim the wrapper.
    const direct = entry.inlines.some((i) => i.node === node || i.node.contains(node) || node.contains(i.node));
    // A block with no own inlines (empty leaf with a <br> filler, or a
    // container whose content lives entirely in child blocks) matches any
    // node it contains that no deeper block already claimed.
    if (direct || entry.inlines.length === 0) return { el, entry };
  }
  let cur: Node | null = node.parentNode;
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
    // lengths of the inlines strictly before that index.
    //
    // A CONTAINER block (a "list" wrapping "list-item" children, say) has no
    // own inlines -- its DOM children are child block elements instead. A
    // browser can report a collapsed caret as (containerEl, domOffset) with
    // domOffset indexing into those children directly (e.g. "between the
    // first and second <li>"). domOffset indexes the children directly here
    // (this must fire for ALL domOffset, including 0 -- (ul, 0) means "before
    // item 0", i.e. item 0's content start, NOT the container's own start),
    // so DESCEND into the addressed child. Recursion re-enters this function
    // with node set to the child block ELEMENT, which findBlock now resolves
    // to that child's own entry (see findBlock's identity short-circuit
    // above) -- bottoming out at a leaf (no child blocks) via the own-inline
    // -sum path below.
    const childBlocks = Array.from(el.children).filter((c) => map.blocks.has(c as HTMLElement)) as HTMLElement[];
    // An empty block can also own child blocks. Its <br> filler is the block's own editable
    // line, so a caret before/after that filler (or the view's nodes before it) belongs to this
    // block, not to the first child.
    const br = fillerOf(el);
    if (entry.inlines.length === 0 && br?.parentNode === el && domOffset <= [...el.childNodes].indexOf(br) + 1) return start;
    if (childBlocks.length > 0 && entry.inlines.length === 0) {
      if (domOffset < childBlocks.length) return domPointToOffset(doc, map, childBlocks[domOffset]!, 0);
      const last = childBlocks[childBlocks.length - 1]!;
      return domPointToOffset(doc, map, last, last.childNodes.length);
    }
    // COMBINED-CONTENT (own inlines AND child blocks): degrade to the
    // block's own content-start rather than mis-splitting domOffset between
    // own inlines and child elements (wrapper-vs-text-node counting is
    // subtle -- own inlines may be mark-wrapped, so domOffset doesn't index
    // entry.inlines 1:1). Never throws; bounded within this block.
    if (childBlocks.length > 0 && entry.inlines.length > 0) return start;
    // OWN content (leaf, or domOffset within this block's own inlines): sum inline lengths.
    let acc = start;
    const own = Array.from(el.childNodes).slice(0, domOffset).filter((n) => !viewOwned.has(n)).length;
    for (let i = 0; i < own && i < entry.inlines.length; i++) acc += entry.inlines[i]!.len;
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
      if (rem <= inl.len) {
        // Islands and inline objects occupy one model position. Keep their caret boundaries
        // in the parent: a point inside the shell can trap typing in uneditable content.
        if (
          inl.node instanceof HTMLElement &&
          (inl.node.hasAttribute("data-z-island") || inl.node.getAttribute("contenteditable") === "false") &&
          inl.node.parentNode === el
        ) {
          const childIndex = Array.from(el.childNodes).indexOf(inl.node);
          if (childIndex !== -1) return { node: el, offset: childIndex + (rem === inl.len ? 1 : 0) };
        }
        return { node: inl.node, offset: rem };
      }
      rem -= inl.len;
    }
    // Empty block (no inline content: a <br>-filler leaf, or a container
    // whose content is entirely in child blocks): land on a node that is
    // actually part of the rendered tree -- returning a freshly-created
    // detached text node here would not be a usable Selection endpoint and
    // would break the round-trip contract.
    //
    // An own filler is already a real caret line, even when child blocks follow it.
    const host = hostOf(el);
    if (fillerOf(el) !== undefined) return { node: host, offset: 0 };
    if (host !== el) return { node: host, offset: 0 };
    // Container boundary: descend to the deepest first-descendant leaf and land
    // on its text node (a bare container element is a poor endpoint).
    let cur: HTMLElement = el;
    for (;;) {
      const firstChild = Array.from(cur.children).find((c) => map.blocks.has(c as HTMLElement)) as HTMLElement | undefined;
      if (!firstChild) break;
      cur = firstChild;
    }
    const leafEntry = map.blocks.get(cur);
    if (leafEntry && leafEntry.inlines.length > 0) return { node: leafEntry.inlines[0]!.node, offset: 0 };
    return { node: cur, offset: 0 }; // empty leaf (<br> filler, or no filler at all): the element itself is a valid endpoint
  }
  throw new Error(`offset ${offset} maps to no block`);
};

// The offset closest to `offset` that this OffsetMap can actually address, or null when the
// map holds no blocks at all (an empty host -- there is no caret to be had). When `offset`
// IS addressable this returns it unchanged, so a caller can use it unconditionally and only
// the unaddressable case moves.
//
// Why this exists: mount's `showBlock` view filter (see mount.ts's opts) deliberately leaves
// whole top-level blocks out of the rendered tree, so the model's offset space is LARGER
// than the offset space this map can address -- a gap that is legitimate, not a bug. An
// offset landing in that gap (a doc-end anchor re-resolved after a peer appended a hidden
// block, say) has a correct answer: the nearest offset the view CAN put a caret on. That is
// what this computes, and offsetToDomPoint stays strict for every caller that has no filter
// installed and for whom such an offset really is a bug.
//
// Nearest is measured against each block's own addressable span [start, start+len]; ties
// resolve to the SMALLER offset (a caret conventionally falls back toward the text it came
// from). That tie-break also makes the mapping monotone -- projection onto a closed subset
// of the line is nondecreasing once ties are broken consistently -- so clamping the two ends
// of an ordered Sel independently can never invert them.
export const nearestRenderedOffset = (doc: Doc, map: OffsetMap, offset: number): number | null => {
  let best: number | null = null;
  let bestDist = Infinity;
  for (const [, entry] of map.blocks) {
    const start = blockStartOffset(doc, entry.markerId);
    const len = entry.inlines.reduce((n, i) => n + i.len, 0);
    const candidate = offset < start ? start : offset > start + len ? start + len : offset;
    if (candidate === offset) return offset;
    const dist = Math.abs(offset - candidate);
    if (dist < bestDist || (dist === bestDist && best !== null && candidate < best)) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
};
