import { offsetOf, positionCount } from "@zettel/model";
import { kindAt } from "./input.js";
import { GROUP } from "./groups.js";
import type { Doc, PositionId } from "@zettel/model";
import { hostOf, kidsOf, viewOwned, zid, type OffsetMap, type OffsetMapEntry } from "./render.js";

type BlockEntry = OffsetMapEntry;

// The caret filler render placed in a block's text host: its <br>, after any of the view's own nodes.
// Children are walked with `kidsOf` throughout: a block can be a list of thousands of items.
const fillerOf = (el: HTMLElement): ChildNode | undefined => kidsOf(hostOf(el)).find((c) => c.nodeName === "BR" && !viewOwned.has(c));
// The block elements among `el`'s children.
const childBlocksOf = (map: OffsetMap, el: HTMLElement): HTMLElement[] => kidsOf(el).filter((c): c is HTMLElement => c instanceof HTMLElement && map.blocks.has(c));

// A block's marker occupies exactly one live position; its own content
// (and, for a container, its first child block) starts immediately after.
const blockStartOffset = (doc: Doc, markerId: PositionId): number => {
  const m = offsetOf(doc, markerId);
  if (m === null) throw new Error(`block marker ${markerId.peer}:${markerId.counter} not in doc`);
  return m + 1;
};

// Find the block that owns `node`: the deepest block element above it that claims it, read
// by walking up its ancestors, so the cost is its depth and not the blocks before it.
//
// Exported: reused directly by mount.ts's
// onCompositionEnd to resolve the composing block WITHOUT a second DOM-node ->
// block-element walker. `range.ts`'s targetRangeToModel does the same job by
// calling domPointToOffset (which calls this internally) rather than
// re-exporting this -- mount.ts needs the ENTRY itself (for blockTextOf/
// blockModelTextOf), not just the resolved offset, so it calls this directly.
export const findBlock = (map: OffsetMap, node: Node): { el: HTMLElement; entry: BlockEntry } => {
  const found = blockAt(map, node);
  if (found === undefined) throw new Error("no block for DOM node");
  return found;
};
export const inBlock = (map: OffsetMap, node: Node): boolean => blockAt(map, node) !== undefined;
const blockAt = (map: OffsetMap, node: Node): { el: HTMLElement; entry: BlockEntry } | undefined => {
  // `node` IS a registered block element (not one of ITS OWN recorded inline
  // nodes, and not necessarily addressed via any inline content at all --
  // e.g. a leaf block's <li> itself, or a container's <ul>). Resolve to it
  // directly. This must run BEFORE the ancestor walk below: for a block
  // with non-empty own inlines that's nested under a container ancestor
  // (whose own inlines are empty), the walk's `direct` check fails on the
  // block's OWN entry (node is the element, not one of its recorded text
  // nodes) and falls through to match the ANCESTOR's entry instead (empty
  // inlines match ANY contained node unconditionally) -- silently resolving
  // a self-addressed leaf to the wrong (shallower) block. Checking identity
  // first removes the ambiguity entirely, for every registered block
  // (leaf or container), nested or not.
  if (node instanceof HTMLElement && map.blocks.has(node)) return { el: node, entry: map.blocks.get(node)! };
  // The blocks containing `node` are its ancestors, so walk up from it, deepest first: the first
  // that claims it wins, else the nearest.
  let nearest: { el: HTMLElement; entry: BlockEntry } | undefined;
  for (let cur: Node | null = node.parentNode; cur !== null; cur = cur.parentNode) {
    const entry = cur instanceof HTMLElement ? map.blocks.get(cur) : undefined;
    if (entry === undefined) continue;
    const el = cur as HTMLElement;
    // A selection can address the mark wrapper itself (e.g. selectNodeContents(link)).
    // Claim its text's block before an empty list container can claim the wrapper.
    const direct = entry.inlines.some((i) => i.node === node || i.node.contains(node) || node.contains(i.node));
    // A block with no own inlines (empty leaf with a <br> filler, or a
    // container whose content lives entirely in child blocks) matches any
    // node it contains that no deeper block already claimed.
    if (direct || entry.inlines.length === 0) return { el, entry };
    nearest ??= { el, entry };
  }
  return nearest;
};

export const domPointToOffset = (doc: Doc, map: OffsetMap, node: Node, domOffset: number): number => {
  const found = blockAt(map, node);
  // A point above every block, on the editor's own element or a group element by child index, as
  // Firefox's select-all makes (Julian 2026-12-20, 'The point reader'): before child k is the start
  // of the first block from there on; with none, the end of the last block before it.
  // Only blocks and group elements are looked into, so a point on an element holding the editor
  // still places nowhere.
  if (found === undefined) {
    const isBlock = (b: Node): b is HTMLElement => b instanceof HTMLElement && map.blocks.has(b);
    const blocksIn = (n: Node): HTMLElement[] => isBlock(n) ? [n] : n instanceof HTMLElement && n.hasAttribute(GROUP) ? childBlocksOf(map, n) : [];
    const kids = kidsOf(node);
    for (const k of kids.slice(domOffset)) {
      const next = blocksIn(k)[0];
      if (next !== undefined) return domPointToOffset(doc, map, next, 0);
    }
    const top = kids.slice(0, domOffset).flatMap(blocksIn).at(-1);
    if (top === undefined) throw new Error("no block for DOM node");
    // The end of its last line: the deepest last block's text runs to the next line break.
    const last = [...top.querySelectorAll("*")].filter(isBlock).at(-1) ?? top;
    let end = blockStartOffset(doc, map.blocks.get(last)!.markerId);
    while (end < positionCount(doc) && kindAt(doc, end) !== "marker") end++;
    return end;
  }
  const { el, entry } = found;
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
    const childBlocks = childBlocksOf(map, el);
    // An empty block can also own child blocks. Its <br> filler is the block's own editable
    // line, so a caret before/after that filler (or the view's nodes before it) belongs to this
    // block, not to the first child.
    const br = fillerOf(el);
    if (entry.inlines.length === 0 && br?.parentNode === el && domOffset <= kidsOf(el).indexOf(br) + 1) return start;
    if (childBlocks.length > 0 && entry.inlines.length === 0) {
      if (domOffset < childBlocks.length) return domPointToOffset(doc, map, childBlocks[domOffset]!, 0);
      const last = childBlocks[childBlocks.length - 1]!;
      return domPointToOffset(doc, map, last, kidsOf(last).length);
    }
    // COMBINED-CONTENT (own inlines AND child blocks): degrade to the
    // block's own content-start rather than mis-splitting domOffset between
    // own inlines and child elements (wrapper-vs-text-node counting is
    // subtle -- own inlines may be mark-wrapped, so domOffset doesn't index
    // entry.inlines 1:1). Never throws; bounded within this block.
    if (childBlocks.length > 0 && entry.inlines.length > 0) return start;
    // OWN content (leaf, or domOffset within this block's own inlines): sum inline lengths.
    let acc = start;
    const own = kidsOf(el).slice(0, domOffset).filter((n) => !viewOwned.has(n)).length;
    for (let i = 0; i < own && i < entry.inlines.length; i++) acc += entry.inlines[i]!.len;
    return acc;
  }

  // A point on the block's named text host (a details' summary), by child index, is the gap before
  // that child: after the inlines that come before it. Read as a mark wrapper it was the text's end,
  // and Chromium's (summary, 1), after the toggle, typed at the summary's end (hunt 3).
  if (node === hostOf(el)) {
    const next = node.childNodes[domOffset];
    return entry.inlines.reduce((at, inl) => next === undefined || inl.node.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING ? at + inl.len : at, start);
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
  // node is in this block but is none of its inlines: a view's own nodes, such as a callout's tone
  // button or the label text in it, where Chromium and WebKit end a target range. It reads as the
  // gap it sits in, after the inlines before it; it read as the block's end, so typing over a range
  // ending in the button deleted the block's text (hunt 3, side finding of bug D).
  return entry.inlines.reduce((at, inl) => inl.node.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING ? at + inl.len : at, start);
};

export const offsetToDomPoint = (doc: Doc, map: OffsetMap, offset: number): { node: Node; offset: number } => {
  // The block holding `offset` is the last marker strictly before it (a block's content starts one
  // after its marker, and its end is the next marker's own offset). Found through the store and the
  // map's marker index; a block the map does not hold, or one that does not cover `offset`, takes
  // the walk below, which answers exactly as before.
  const markerId = doc.store.blockAt(offset);
  const el = markerId === null ? undefined : map.byMarker.get(zid(markerId));
  const entry = el === undefined ? undefined : map.blocks.get(el);
  if (el !== undefined && entry !== undefined) {
    const point = pointIn(doc, map, el, entry, offset);
    if (point !== null) return point;
  }
  for (const [el, entry] of map.blocks) {
    const point = pointIn(doc, map, el, entry, offset);
    if (point !== null) return point;
  }
  throw new Error(`offset ${offset} maps to no block`);
};

// The DOM point for `offset` in the block `el`, or null when the block does not cover it.
const pointIn = (doc: Doc, map: OffsetMap, el: HTMLElement, entry: BlockEntry, offset: number): { node: Node; offset: number } | null => {
  const start = blockStartOffset(doc, entry.markerId);
  const len = entry.inlines.reduce((n, i) => n + i.len, 0);
  if (offset < start || offset > start + len) return null;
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
        const childIndex = kidsOf(el).indexOf(inl.node);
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
  // An own filler is already a real caret line, even when child blocks follow it. The caret goes
  // just before it when everything a view drew first takes no caret: WebKit takes none before a
  // contenteditable=false control such as a details' toggle, and typed the next letter at the end of
  // the block above (hunt 3, item I). Past a control that takes one, as a callout's tone button
  // does, ArrowLeft stepped into its label instead of leaving the line, so the caret stays first.
  const host = hostOf(el);
  const filler = fillerOf(el);
  if (filler !== undefined) {
    const before = [...host.childNodes].slice(0, [...host.childNodes].indexOf(filler));
    const caretless = before.every((n) => n instanceof HTMLElement && n.matches('[contenteditable="false"]'));
    return { node: host, offset: caretless ? before.length : 0 };
  }
  if (host !== el) return { node: host, offset: 0 };
  // Container boundary: descend to the deepest first-descendant leaf and land
  // on its text node (a bare container element is a poor endpoint).
  let cur: HTMLElement = el;
  for (;;) {
    const firstChild = childBlocksOf(map, cur)[0];
    if (!firstChild) break;
    cur = firstChild;
  }
  const leafEntry = map.blocks.get(cur);
  if (leafEntry && leafEntry.inlines.length > 0) return { node: leafEntry.inlines[0]!.node, offset: 0 };
  return { node: cur, offset: 0 }; // empty leaf (<br> filler, or no filler at all): the element itself is a valid endpoint
};
