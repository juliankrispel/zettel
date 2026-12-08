// @vitest-environment jsdom
import { expect, test, describe } from "vitest";
import { doc, marker, text, inlineObject, island, pid, applyOp, offsetOf, createSchema, type Doc } from "@zettel/model";
import { kitDefinitions } from "@zettel/test-islands";
import { inlineObjects as reviewObjects, review } from "@zettel/review";
import { addMark, project, render } from "@zettel/test-islands/bound";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";
import type { OffsetMap, OffsetMapEntry } from "./render.js";
import { figure } from "@zettel/island-figure";
import { kit } from "@zettel/kit";

// Fixture A: two sibling leaf blocks, each with a single text run.
// Ids are spaced out (peer "a", gaps of >=20) so no text run's counter range
// ever overlaps a later run's id -- see selection: run ids that fall inside an
// earlier text run's [startId, startId+len) window resolve via offsetOf's
// peer+counter arithmetic to a position INSIDE that earlier run, not to the
// run that actually owns the id. render.test.ts's fixtures use tight ids
// (fine there, since render.ts never calls offsetOf) but selection.ts's
// domPointToOffset/offsetToDomPoint go through offsetOf, so colliding ids
// would silently corrupt the mapping. Live offsets for fixture A:
//   0=marker(block1) 1='a' 2='b' 3='c' 4=marker(block2) 5='w' 6='x' 7='y' 8='z'
const twoBlockDoc = () =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abc"),
    marker(pid("a", 20), "heading"), text(pid("a", 21), "wxyz"),
  );

test("caret in block 2's text at intra-offset 1 maps to the correct model offset, and round-trips", () => {
  const d = twoBlockDoc();
  const { root, map } = render(project(d));
  const block2Text = root.children[1]!.childNodes[0]!;
  expect(block2Text.textContent).toBe("wxyz");

  const offset = domPointToOffset(d, map, block2Text, 1);
  expect(offset).toBe(6); // blockStart(5) + 1 = 'x'

  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(block2Text);
  expect(point.offset).toBe(1);
});

test("caret at a block boundary (offset 0 of a block's text) maps to the block's content-start offset, and round-trips", () => {
  const d = twoBlockDoc();
  const { root, map } = render(project(d));
  const block1Text = root.children[0]!.childNodes[0]!;

  const offset = domPointToOffset(d, map, block1Text, 0);
  expect(offset).toBe(1); // right after the block1 marker

  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(block1Text);
  expect(point.offset).toBe(0);
});

test("caret at the end of a block's text round-trips to the end of that block's own text node (not the next block's start)", () => {
  const d = twoBlockDoc();
  const { root, map } = render(project(d));
  const block1Text = root.children[0]!.childNodes[0]!;

  const offset = domPointToOffset(d, map, block1Text, 3); // end of "abc"
  expect(offset).toBe(4);

  // Offset 4 is the boundary between block1's end and block2's marker position.
  // Pinned behavior: it resolves to block1's end (map iteration hits the earlier
  // block first), not to "before block2's first char".
  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(block1Text);
  expect(point.offset).toBe(3);
});

test("the offset after an opaque figure maps to the parent block boundary, not inside the figure", () => {
  const d = doc(
    marker(pid("fig", 0), "paragraph"),
    island(pid("fig", 1), "figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "Map" }, {}),
  );
  const { root, map } = render(project(d), { views: [...kit.views, figure] });
  const paragraph = root.querySelector("p")!;
  const figureEl = root.querySelector("figure")!;

  const point = offsetToDomPoint(d, map, 2);
  expect(point).toEqual({ node: paragraph, offset: 1 });
  expect(point.node).not.toBe(figureEl);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(2);
});

test("caret addressed to the block element itself (not a text node) resolves via child-index accounting", () => {
  const d = twoBlockDoc();
  const { root, map } = render(project(d));
  const block1El = root.children[0] as HTMLElement;
  const block1Text = block1El.childNodes[0]!;
  expect(block1El.childNodes).toHaveLength(1);

  // domOffset 0 on the element == "before childNodes[0]" == same logical caret
  // as (block1Text, 0).
  expect(domPointToOffset(d, map, block1El, 0)).toBe(domPointToOffset(d, map, block1Text, 0));
  // domOffset 1 (== childNodes.length) == "after the last child" == same
  // logical caret as (block1Text, 3) (end of text).
  expect(domPointToOffset(d, map, block1El, 1)).toBe(domPointToOffset(d, map, block1Text, 3));
});

test("empty block (rendered as <br>, empty inlines) maps to its content-start offset regardless of whether the <p> or the <br> is addressed, and round-trips to the <p> element", () => {
  const d = doc(marker(pid("e", 0), "paragraph"));
  const { root, map } = render(project(d));
  const p = root.children[0] as HTMLElement;
  const br = p.childNodes[0]!;
  expect(p.innerHTML).toBe("<br>");

  const expected = 1; // offsetOf(marker e:0) == 0, content starts at +1
  expect(domPointToOffset(d, map, p, 0)).toBe(expected);
  expect(domPointToOffset(d, map, br, 0)).toBe(expected);

  const point = offsetToDomPoint(d, map, expected);
  // Must land on a node that is actually part of the rendered tree (the <p>
  // itself), not a freshly-allocated detached text node -- a detached node
  // cannot be used as a real Selection endpoint.
  expect(point.node).toBe(p);
  expect(point.offset).toBe(0);
  expect(root.contains(point.node)).toBe(true);

  // And that round-trips back to the same model offset.
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(expected);
});

test("multi-inline block (text, inline-object placeholder, text): boundary offsets round-trip and prefer the end of the earlier inline", () => {
  const d = doc(
    marker(pid("c", 0), "paragraph"),
    text(pid("c", 1), "ab"),
    inlineObject(pid("c", 20), "widget"),
    text(pid("c", 21), "cd"),
  );
  const { root, map } = render(project(d));
  const p = root.children[0] as HTMLElement;
  expect(p.childNodes).toHaveLength(3);
  const [abNode, widgetNode, cdNode] = p.childNodes as unknown as [Node, Node, Node];
  expect(abNode.textContent).toBe("ab");
  expect(widgetNode.textContent).toBe("￼");
  expect(cdNode.textContent).toBe("cd");

  // Two different DOM points denote the same logical boundary (end of "ab" ==
  // start of the inline-object's one position).
  const endOfAb = domPointToOffset(d, map, abNode, 2);
  const startOfWidget = domPointToOffset(d, map, widgetNode, 0);
  expect(endOfAb).toBe(3);
  expect(startOfWidget).toBe(3);

  // The canonical (pinned) round-trip target for that shared offset is the
  // end of the earlier text node, not the start of the widget placeholder.
  const point = offsetToDomPoint(d, map, 3);
  expect(point.node).toBe(abNode);
  expect(point.offset).toBe(2);

  // Intra-offset within the trailing text run, after the widget.
  const midCd = domPointToOffset(d, map, cdNode, 1);
  expect(midCd).toBe(5);
  const midCdPoint = offsetToDomPoint(d, map, 5);
  expect(midCdPoint.node).toBe(cdNode);
  expect(midCdPoint.offset).toBe(1);
});

test("nested blocks: caret inside a list-item's text resolves to the deepest (list-item) block, not the outer list", () => {
  const d = doc(
    marker(pid("b", 0), "list"),
    marker(pid("b", 1), "list-item", {}, pid("b", 0)), text(pid("b", 2), "aa"),
    marker(pid("b", 20), "list-item", {}, pid("b", 0)), text(pid("b", 21), "bb"),
  );
  const { root, map } = render(project(d));
  const list = root.children[0]!;
  const item2 = list.children[1]!;
  const item2Text = item2.childNodes[0]!;
  expect(item2Text.textContent).toBe("bb");

  const offset = domPointToOffset(d, map, item2Text, 1);
  // If findBlock incorrectly matched the outer <ul> (whose own inlines are
  // empty) instead of the <li>, this would come back as 1 (the list's own
  // content-start) instead of 6.
  expect(offset).toBe(6);

  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(item2Text);
  expect(point.offset).toBe(1);
});

test("domPointToOffset throws for a DOM node that belongs to no block in the map", () => {
  const d = twoBlockDoc();
  const { map } = render(project(d));
  const foreign = document.createTextNode("nowhere");
  expect(() => domPointToOffset(d, map, foreign, 0)).toThrow();
});

test("domPointToOffset descends when a caret is addressed against a container block element's child index, instead of throwing or returning the container's content-start offset", () => {
  // A "list" marker whose own inlines are empty (it has no own text) and whose
  // DOM children are child BLOCK elements (two "list-item" <li>s). A real
  // browser can report a collapsed caret as (containerElement, childIndex) --
  // e.g. (ulElement, 1) meaning "between the first and second <li>". The block-
  // element-addressed branch of domPointToOffset descends into the addressed
  // child block instead of silently treating this as "content start" (domOffset
  // 0's meaning for a leaf) or throwing.
  const d = doc(
    marker(pid("g", 0), "list"),
    marker(pid("g", 1), "list-item", {}, pid("g", 0)), text(pid("g", 2), "project"),
    marker(pid("g", 20), "list-item", {}, pid("g", 0)), text(pid("g", 21), "render"),
  );
  const { root, map } = render(project(d));
  const list = root.children[0] as HTMLElement;
  expect(list.tagName).toBe("UL");
  expect(list.children).toHaveLength(2);
  const item1Text = list.children[0]!.childNodes[0]!;
  const item2Text = list.children[1]!.childNodes[0]!;

  // domOffset 0 addresses "before the first <li>" -- item 0's content start.
  expect(domPointToOffset(d, map, list, 0)).toBe(domPointToOffset(d, map, item1Text, 0));
  // domOffset 1 addresses "before the second <li>" -- item 1's content start,
  // NOT the (empty) list's own content start.
  expect(domPointToOffset(d, map, list, 1)).toBe(domPointToOffset(d, map, item2Text, 0));
  // domOffset === childCount addresses "after the last <li>" -- item 1's end.
  expect(domPointToOffset(d, map, list, 2)).toBe(domPointToOffset(d, map, item2Text, 6));
});

// Fixture: one paragraph, text "plainboldbi" (11 chars, model offsets 1..11
// after the marker@0), with "bold" (offsets 6-9) marked bold and "bi"
// (offsets 10-11) marked bold+italic. Renders as three siblings:
//   "plain" (bare text), <strong>bold</strong>, <strong><em>bi</em></strong>
const marksDoc = () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "plainboldbi"));
  d = applyOp(d, addMark(d, 6, 10, "bold", pid("base", 20), true)); // "bold"
  d = applyOp(d, addMark(d, 10, 12, "bold", pid("base", 21), true)); // "bi"
  d = applyOp(d, addMark(d, 10, 12, "italic", pid("base", 22), true)); // "bi"
  return d;
};

test("selection through inline-mark elements: nested text nodes, boundaries, and element-addressed points all round-trip", () => {
  const d = marksDoc();
  const { root, map } = render(project(d));
  const p = root.children[0] as HTMLElement;
  expect(p.textContent).toBe("plainboldbi");
  expect(p.childNodes).toHaveLength(3);

  const [plainText, strongBold, strongBI] = Array.from(p.childNodes) as [Node, HTMLElement, HTMLElement];
  expect(plainText.nodeType).toBe(Node.TEXT_NODE);
  expect(plainText.textContent).toBe("plain");

  expect(strongBold.tagName).toBe("STRONG");
  expect(strongBold.textContent).toBe("bold");
  expect(strongBold.childNodes).toHaveLength(1);
  const boldText = strongBold.childNodes[0]!;
  expect(boldText.nodeType).toBe(Node.TEXT_NODE);

  expect(strongBI.tagName).toBe("STRONG");
  expect(strongBI.childNodes).toHaveLength(1);
  const em = strongBI.childNodes[0] as HTMLElement;
  expect(em.tagName).toBe("EM");
  expect(em.textContent).toBe("bi");
  expect(em.childNodes).toHaveLength(1);
  const biText = em.childNodes[0]!;
  expect(biText.nodeType).toBe(Node.TEXT_NODE);

  // --- Baseline: caret inside a nested text node (already worked pre-task). ---
  expect(domPointToOffset(d, map, plainText, 0)).toBe(1);
  expect(domPointToOffset(d, map, plainText, 5)).toBe(6); // end of "plain"
  expect(domPointToOffset(d, map, boldText, 0)).toBe(6); // start of "bold" -- same offset as end of "plain"
  expect(domPointToOffset(d, map, boldText, 2)).toBe(8); // "bo|ld"
  expect(domPointToOffset(d, map, boldText, 4)).toBe(10); // end of "bold"
  expect(domPointToOffset(d, map, biText, 0)).toBe(10); // start of "bi" -- same offset as end of "bold"
  expect(domPointToOffset(d, map, biText, 1)).toBe(11); // "b|i"
  expect(domPointToOffset(d, map, biText, 2)).toBe(12); // end of "bi"

  // Round trip: an interior offset of a nested run resolves back to that same
  // nested text node.
  let point = offsetToDomPoint(d, map, 8);
  expect(point.node).toBe(boldText);
  expect(point.offset).toBe(2);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(8);

  point = offsetToDomPoint(d, map, 11);
  expect(point.node).toBe(biText);
  expect(point.offset).toBe(1);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(11);

  // Boundary offsets (plain<->bold, bold<->bold-italic) are pinned to the end
  // of the EARLIER run (consistent with the multi-inline pinned-boundary
  // behavior already tested above).
  point = offsetToDomPoint(d, map, 6);
  expect(point.node).toBe(plainText);
  expect(point.offset).toBe(5);

  point = offsetToDomPoint(d, map, 10);
  expect(point.node).toBe(boldText);
  expect(point.offset).toBe(4);

  // --- Addition: a DOM point addressed to an inline-mark ELEMENT, not a text
  // node (browsers report selection endpoints like (strongEl, 0)/(strongEl, 1)
  // for a caret landing at the edge of a mark). Must resolve, not throw. ---
  expect(domPointToOffset(d, map, strongBold, 0)).toBe(6); // start of "bold"
  expect(domPointToOffset(d, map, strongBold, 1)).toBe(10); // end of "bold" (childNodes.length === 1)

  expect(domPointToOffset(d, map, strongBI, 0)).toBe(10); // start of "bi"
  expect(domPointToOffset(d, map, strongBI, 1)).toBe(12); // end of "bi" (childNodes.length === 1)

  expect(domPointToOffset(d, map, em, 0)).toBe(10); // start of "bi", addressed via the inner <em>
  expect(domPointToOffset(d, map, em, 1)).toBe(12); // end of "bi"
});

// Fixture: one paragraph, text "plainlinktail" (13 chars, model offsets 1..13 after the
// marker@0), with "link" (offsets 6-10) wrapped in a link mark, and "li" (offsets 6-8, the
// FIRST two chars of the link run) ALSO bold -- i.e. an overlapping link+bold run. The
// projection splits inline content into runs by distinct attrs combination (same as
// adjacent-but-differently-marked bold/italic runs elsewhere in this file): "plain" (bare),
// "li" (link+bold), "nk" (link-only), "tail" (bare). captureInline COALESCES consecutive runs
// sharing the same link value under one shared <a>, so "li" and "nk" render inside a SINGLE
// <a>: "plain" (bare text), <a href>[<strong>li</strong>, "nk" text]</a>, "tail" (bare text).
// This proves selection.ts (domPointToOffset/offsetToDomPoint) is tag-agnostic: it never
// special-cased <strong>/<em>/<a> by tag name or nesting depth, so the coalesced <a> --
// including a nested <a><strong> plus sibling bare text inside the same <a> -- resolves for
// free, with ZERO changes to selection.ts.
const linkDoc = () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "plainlinktail"));
  d = applyOp(d, addMark(d, 6, 10, "link", pid("base", 20), "https://example.com")); // "link"
  d = applyOp(d, addMark(d, 6, 8, "bold", pid("base", 21), true)); // "li" (nested inside the link)
  return d;
};

test("selection through a valued link mark: a point inside <a>'s plain text maps to the right offset and inverts, including the link/plain boundary and a nested <a><strong>", () => {
  const d = linkDoc();
  const { root, map } = render(project(d));
  const p = root.children[0] as HTMLElement;
  expect(p.textContent).toBe("plainlinktail");
  // Structure: "plain" (bare text), <a href>[<strong>li</strong>, "nk"]</a> (coalesced), "tail".
  expect(p.childNodes).toHaveLength(3);
  const [plainText, a, tailText] = Array.from(p.childNodes) as [Node, HTMLElement, Node];
  expect(plainText.textContent).toBe("plain");
  expect(a.tagName).toBe("A");
  expect(a.getAttribute("href")).toBe("https://example.com");
  expect(tailText.textContent).toBe("tail");

  expect(a.childNodes).toHaveLength(2);
  const strong = a.childNodes[0] as HTMLElement;
  expect(strong.tagName).toBe("STRONG");
  expect(strong.textContent).toBe("li");
  const liText = strong.childNodes[0]!;
  expect(liText.nodeType).toBe(Node.TEXT_NODE);

  const nkText = a.childNodes[1]!;
  expect(nkText.nodeType).toBe(Node.TEXT_NODE);
  expect(nkText.textContent).toBe("nk");

  // A point inside the plain "nk" text node, nested one level (<a> only).
  expect(domPointToOffset(d, map, nkText, 0)).toBe(8); // start of "nk" -- same offset as end of "li"
  expect(domPointToOffset(d, map, nkText, 1)).toBe(9); // "n|k"
  expect(domPointToOffset(d, map, nkText, 2)).toBe(10); // end of "link"
  let point = offsetToDomPoint(d, map, 9);
  expect(point.node).toBe(nkText);
  expect(point.offset).toBe(1);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(9);

  // The plain/link boundary: end of "plain" (offset 6) == start of the link run's nested
  // <strong> text. Pinned to the end of the EARLIER (plain) run, consistent with the
  // existing boundary-pinning behavior tested elsewhere in this file.
  expect(domPointToOffset(d, map, plainText, 5)).toBe(6);
  expect(domPointToOffset(d, map, liText, 0)).toBe(6);
  point = offsetToDomPoint(d, map, 6);
  expect(point.node).toBe(plainText);
  expect(point.offset).toBe(5);

  // A point nested two levels deep, inside <a><strong>: the "li" text node.
  expect(domPointToOffset(d, map, liText, 1)).toBe(7); // "l|i"
  point = offsetToDomPoint(d, map, 7);
  expect(point.node).toBe(liText);
  expect(point.offset).toBe(1);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(7);

  // The boundary BETWEEN the two coalesced runs INSIDE the same <a> (li/nk, same href,
  // different attrs): end of "li" (offset 8) == start of "nk". Pinned to the end of the
  // earlier run.
  expect(domPointToOffset(d, map, liText, 2)).toBe(8);
  expect(domPointToOffset(d, map, nkText, 0)).toBe(8);
  point = offsetToDomPoint(d, map, 8);
  expect(point.node).toBe(liText);
  expect(point.offset).toBe(2);

  // The link/tail boundary: end of "link" (offset 10) == start of "tail".
  expect(domPointToOffset(d, map, nkText, 2)).toBe(10);
  expect(domPointToOffset(d, map, tailText, 0)).toBe(10);
  point = offsetToDomPoint(d, map, 10);
  expect(point.node).toBe(nkText);
  expect(point.offset).toBe(2);

  // Element-addressed points against the (coalesced) <a> and the nested <strong> wrapper.
  // `a` now spans BOTH runs (li + nk): domOffset 0 is its start (6), any domOffset > 0 is
  // its end (10) -- the whole coalesced span, per the "just after it" element-address rule.
  expect(domPointToOffset(d, map, a, 0)).toBe(6); // start of "li"
  expect(domPointToOffset(d, map, a, 1)).toBe(10); // end of "nk" (childNodes.length === 2)
  expect(domPointToOffset(d, map, strong, 0)).toBe(6);
  expect(domPointToOffset(d, map, strong, 1)).toBe(8);
});

test("domPointToOffset still descends (not throws) for a caret addressed against a container block element's child index, even in a doc with marks elsewhere (inline-mark handling must not swallow the container-block case)", () => {
  const listDoc = doc(
    marker(pid("h", 0), "list"),
    marker(pid("h", 1), "list-item", {}, pid("h", 0)), text(pid("h", 2), "x"),
    marker(pid("h", 20), "list-item", {}, pid("h", 0)), text(pid("h", 21), "y"),
  );
  const { root: listRoot, map: listMap } = render(project(listDoc));
  const ul = listRoot.children[0] as HTMLElement;
  expect(ul.tagName).toBe("UL");
  const item2Text = ul.children[1]!.childNodes[0]!;
  expect(domPointToOffset(listDoc, listMap, ul, 1)).toBe(domPointToOffset(listDoc, listMap, item2Text, 0));
});

// --- Nested-block selection: container-addressed child-descent (task 1 of the
// m3.1c-nested-selection slice). Ids gapped by >=20 within each peer, following
// this file's established convention (see twoBlockDoc's comment above), so no
// text run's counter range ever collides with a later marker's own id.
const threeItemListDoc = () =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"),
    marker(pid("a", 20), "list-item", {}, pid("a", 0)), text(pid("a", 21), "bbb"),
    marker(pid("a", 40), "list-item", {}, pid("a", 0)), text(pid("a", 41), "ccc"),
  ); // projects to <ul><li>aaa</li><li>bbb</li><li>ccc</li></ul>

test("container-addressed descent: (ul, k) for each item index resolves to that item's content start, and (ul, numItems) resolves to the last item's end -- none throw", () => {
  const d = threeItemListDoc();
  const { root, map } = render(project(d));
  const ul = root.children[0] as HTMLElement;
  expect(ul.tagName).toBe("UL");
  expect(ul.children).toHaveLength(3);
  const [item0, item1, item2] = Array.from(ul.children) as HTMLElement[];
  const item0Text = item0!.childNodes[0]!;
  const item1Text = item1!.childNodes[0]!;
  const item2Text = item2!.childNodes[0]!;

  expect(domPointToOffset(d, map, ul, 0)).toBe(domPointToOffset(d, map, item0Text, 0));
  expect(domPointToOffset(d, map, ul, 1)).toBe(domPointToOffset(d, map, item1Text, 0));
  expect(domPointToOffset(d, map, ul, 2)).toBe(domPointToOffset(d, map, item2Text, 0));
  expect(domPointToOffset(d, map, ul, 3)).toBe(domPointToOffset(d, map, item2Text, 3)); // === numItems -> last item's END
});

test("no-throw sweep: domPointToOffset(ul, k) does not throw for any k in 0..childCount", () => {
  const d = threeItemListDoc();
  const { root, map } = render(project(d));
  const ul = root.children[0] as HTMLElement;
  for (let k = 0; k <= ul.children.length; k++) {
    expect(() => domPointToOffset(d, map, ul, k)).not.toThrow();
  }
});

test("round-trip: a caret inside an item's text survives domPointToOffset -> offsetToDomPoint", () => {
  const d = threeItemListDoc();
  const { root, map } = render(project(d));
  const ul = root.children[0] as HTMLElement;
  const item1Text = ul.children[1]!.childNodes[0]!;

  const offset = domPointToOffset(d, map, item1Text, 1);
  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(item1Text);
  expect(point.offset).toBe(1);
});

test("offsetToDomPoint at a container boundary lands inside the right <li>'s text, not the bare <ul>", () => {
  const d = threeItemListDoc();
  const { root, map } = render(project(d));
  const ul = root.children[0] as HTMLElement;
  const item0Text = ul.children[0]!.childNodes[0]!;

  const offset = domPointToOffset(d, map, ul, 0); // item 0's content start
  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(item0Text);
  expect(point.offset).toBe(0);
});

test("empty item: a list-item with no own text (marker only, <br> filler) resolves without throwing, whether addressed via the <li> or the containing <ul>", () => {
  const d = doc(marker(pid("i", 0), "list"), marker(pid("i", 1), "list-item", {}, pid("i", 0)));
  const { root, map } = render(project(d));
  const ul = root.children[0] as HTMLElement;
  const li = ul.children[0] as HTMLElement;
  expect(li.innerHTML).toBe("<br>");

  expect(() => domPointToOffset(d, map, ul, 0)).not.toThrow();
  expect(() => domPointToOffset(d, map, li, 0)).not.toThrow();
  expect(domPointToOffset(d, map, ul, 0)).toBe(domPointToOffset(d, map, li, 0));

  const point = offsetToDomPoint(d, map, domPointToOffset(d, map, li, 0));
  expect(root.contains(point.node)).toBe(true);
});

test("nested list: a list-item with no own text keeps its caret on its own filler line", () => {
  // outer list -> list-item (no own text) -> nested list -> list-item -> text "deep"
  const d = doc(
    marker(pid("j", 0), "list"),
    marker(pid("j", 1), "list-item", {}, pid("j", 0)),
    marker(pid("j", 2), "list", {}, pid("j", 1)),
    marker(pid("j", 3), "list-item", {}, pid("j", 2)), text(pid("j", 4), "deep"),
  );
  const { root, map } = render(project(d));
  const outerUl = root.children[0] as HTMLElement;
  const outerLi = outerUl.children[0] as HTMLElement;
  const innerUl = outerLi.querySelector("ul")!;
  const innerLi = innerUl.children[0] as HTMLElement;
  const innerLiText = innerLi.childNodes[0]!;
  expect(outerLi.firstElementChild?.tagName).toBe("BR");
  expect(innerLiText.textContent).toBe("deep");

  const offset = domPointToOffset(d, map, outerUl, 0);
  expect(offset).toBe(domPointToOffset(d, map, outerLi, 0));
  expect(offset).not.toBe(domPointToOffset(d, map, innerLiText, 0));

  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(outerLi);
  expect(point.offset).toBe(0);
});

test("blockquote with paragraph children round-trips a caret through container descent", () => {
  const d = doc(
    marker(pid("k", 0), "blockquote"),
    marker(pid("k", 1), "paragraph", {}, pid("k", 0)), text(pid("k", 2), "one"),
    marker(pid("k", 20), "paragraph", {}, pid("k", 0)), text(pid("k", 21), "two"),
  );
  const { root, map } = render(project(d));
  const bq = root.children[0] as HTMLElement;
  expect(bq.tagName).toBe("BLOCKQUOTE");
  expect(bq.children).toHaveLength(2);
  const [p0, p1] = Array.from(bq.children) as HTMLElement[];
  const p0Text = p0!.childNodes[0]!;
  const p1Text = p1!.childNodes[0]!;

  expect(domPointToOffset(d, map, bq, 0)).toBe(domPointToOffset(d, map, p0Text, 0));
  expect(domPointToOffset(d, map, bq, 1)).toBe(domPointToOffset(d, map, p1Text, 0));

  const offset = domPointToOffset(d, map, p1Text, 2);
  const point = offsetToDomPoint(d, map, offset);
  expect(point.node).toBe(p1Text);
  expect(point.offset).toBe(2);
});

test("combined-content (own text AND a nested child block): domPointToOffset degrades to the block's own content-start instead of throwing or mis-splitting domOffset", () => {
  // list-item (own text "own") with a nested list child (list-item "sub") --
  // the schema's nesting rule lets a list-item hold a paragraph or a list, so a list-item may carry
  // both its own inline content and a nested block.
  const d = doc(
    marker(pid("m", 0), "list"),
    marker(pid("m", 1), "list-item", {}, pid("m", 0)), text(pid("m", 2), "own"),
    marker(pid("m", 20), "list", {}, pid("m", 1)),
    marker(pid("m", 21), "list-item", {}, pid("m", 20)), text(pid("m", 22), "sub"),
  );
  const { root, map } = render(project(d));
  const outerLi = root.children[0]!.children[0] as HTMLElement;
  expect(outerLi.childNodes).toHaveLength(2); // own text "own", then the nested <ul>
  expect(outerLi.childNodes[0]!.textContent).toBe("own");

  const expectedStart = domPointToOffset(d, map, outerLi.childNodes[0]!, 0); // block's own content-start
  for (const k of [0, 1, 2]) {
    expect(() => domPointToOffset(d, map, outerLi, k)).not.toThrow();
    expect(domPointToOffset(d, map, outerLi, k)).toBe(expectedStart); // bounded, in-block result
  }
});

// ============================================================================
// Task 5 (gboard-composition), Step 4a: the retirement gate. block-text.ts used to export
// a second caret reader, `blockCaretOffset` -- a same-module walker over `entry.inlines`
// that this file's own `domPointToOffset` PRE-DATES and duplicates for the simple cases.
// Task 5 retired the export (block-text.ts, block-text.test.ts) because production must
// end that task with exactly ONE caret reader; this differential gate is what proves the
// hardened reader (domPointToOffset) still agrees with the retired walker wherever the
// walker COULD answer, so drift in the entry.inlines[].len accounting is caught the day
// it happens rather than the day a caret lands in the wrong block.
// ============================================================================
describe("differential gate: domPointToOffset agrees with the retired same-module oracle wherever the oracle can answer", () => {
  // TEST-SIDE ORACLE, NOT PRODUCTION CODE. DO NOT EXPORT.
  // The naive same-module walker block-text.ts used to export as `blockCaretOffset`. Kept
  // only here to assert that the hardened reader (domPointToOffset) agrees with it on the
  // simple cases, so drift in the entry.inlines[].len accounting is caught the day it
  // happens rather than the day a caret lands in the wrong block. domPointToOffset is the
  // production reader precisely BECAUSE this one refuses mark wrappers, block-element-
  // addressed points, and container blocks -- see the null cases below, which this gate
  // exercises as evidence of the divergence, not as something to paper over.
  const blockCaretOffsetOracle = (
    entry: { inlines: { node: Node; len: number }[] },
    node: Node,
    nodeOffset: number,
  ): number | null => {
    let seen = 0;
    for (const inline of entry.inlines) {
      if (inline.node === node) return seen + nodeOffset;
      seen += inline.len;
    }
    return null;
  };

  // The oracle answers in BLOCK-RELATIVE offset space (same as its retired original);
  // domPointToOffset answers in ABSOLUTE model-offset space (it adds the block's own
  // content-start internally -- see domPointToOffset's own doc comment). Derived here via
  // `offsetOf(doc, entry.markerId) + 1`, mirroring spanFrom's/blockStartOffset's own
  // "marker occupies one position, content starts immediately after" rule (reading.ts,
  // selection.ts) -- NOT by calling domPointToOffset itself for some other point in the
  // block, which would make the comparison circular.
  const assertAgreesWhereOracleAnswers = (
    d: Doc, map: OffsetMap, entry: OffsetMapEntry, node: Node, nodeOffset: number,
  ): void => {
    const oracle = blockCaretOffsetOracle(entry, node, nodeOffset);
    if (oracle === null) return; // oracle refuses -- nothing to compare here
    const contentStart = offsetOf(d, entry.markerId)! + 1;
    expect(domPointToOffset(d, map, node, nodeOffset)).toBe(contentStart + oracle);
  };

  test("plain text block: oracle and domPointToOffset agree at the start, middle, and end", () => {
    const d = twoBlockDoc();
    const { root, map } = render(project(d));
    const block1El = root.children[0] as HTMLElement;
    const block1Text = block1El.childNodes[0]!;
    const entry = map.blocks.get(block1El)!;
    assertAgreesWhereOracleAnswers(d, map, entry, block1Text, 0);
    assertAgreesWhereOracleAnswers(d, map, entry, block1Text, 2);
    assertAgreesWhereOracleAnswers(d, map, entry, block1Text, 3);
  });

  test("mark-wrapper block: oracle CAN answer for the nested text node directly, but refuses the <strong> wrapper element itself -- domPointToOffset resolves both", () => {
    const d = marksDoc();
    const { root, map } = render(project(d));
    const p = root.children[0] as HTMLElement;
    const entry = map.blocks.get(p)!;
    const strongBold = p.childNodes[1] as HTMLElement;
    const boldText = strongBold.childNodes[0]!;
    assertAgreesWhereOracleAnswers(d, map, entry, boldText, 2);
    expect(blockCaretOffsetOracle(entry, strongBold, 0)).toBeNull();
    expect(() => domPointToOffset(d, map, strongBold, 0)).not.toThrow();
  });

  test("block-element-addressed point: oracle refuses (the block element is not one of its own inlines), domPointToOffset resolves via child-index accounting", () => {
    const d = twoBlockDoc();
    const { root, map } = render(project(d));
    const block1El = root.children[0] as HTMLElement;
    const entry = map.blocks.get(block1El)!;
    expect(blockCaretOffsetOracle(entry, block1El, 0)).toBeNull();
    expect(() => domPointToOffset(d, map, block1El, 0)).not.toThrow();
  });

  test("container block: oracle refuses (the container owns no inlines of its own), domPointToOffset descends into the addressed child", () => {
    const d = threeItemListDoc();
    const { root, map } = render(project(d));
    const ul = root.children[0] as HTMLElement;
    const entry = map.blocks.get(ul)!;
    expect(entry.inlines.length).toBe(0);
    expect(blockCaretOffsetOracle(entry, ul, 1)).toBeNull();
    expect(() => domPointToOffset(d, map, ul, 1)).not.toThrow();
  });

  // Island-bearing block: a HAND-BUILT entry (mirrors block-text.test.ts's own approach),
  // not routed through render.ts -- a real island view's shell renders
  // through @zettel/test-islands (see islands-integration.test.ts), more machinery than this
  // gate needs. What matters here is only the (node, len) SHAPE render.ts's captureInline
  // produces for an island shell: `len: 1` while the shell's own DOM textContent is its
  // rendered interior, arbitrarily longer. That mismatch is exactly what "prove it" (the
  // brief's Step 4a) perturbs: swap the oracle's accumulation to sum
  // `node.textContent.length` instead of `len` and this is the one case among the five in
  // this file that goes red, because it is the only fixture where a node's textContent
  // length and its model `len` genuinely diverge.
  test("island-bearing block: oracle and domPointToOffset agree on the text either side of the island shell", () => {
    const markerId = pid("isl", 0);
    const d = doc(
      marker(markerId, "paragraph"),
      text(pid("isl", 10), "ab"),
      island(pid("isl", 20), "table"),
      text(pid("isl", 30), "c"),
    );
    const p = document.createElement("p");
    const abNode = document.createTextNode("ab");
    const islandShell = document.createElement("table");
    islandShell.textContent = "way more interior text than one model position";
    const cNode = document.createTextNode("c");
    p.append(abNode, islandShell, cNode);
    const entry: OffsetMapEntry = {
      markerId,
      inlines: [{ node: abNode, len: 2 }, { node: islandShell, len: 1 }, { node: cNode, len: 1 }],
    };
    const map: OffsetMap = { blocks: new Map([[p, entry]]) };

    assertAgreesWhereOracleAnswers(d, map, entry, abNode, 0);
    assertAgreesWhereOracleAnswers(d, map, entry, abNode, 2);
    assertAgreesWhereOracleAnswers(d, map, entry, cNode, 0);
  });
});

test("mention boundaries keep the caret outside the uneditable chip and round-trip", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), inlineObject(pid("m", 1), "mention", { seat: "nik" }));
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, reviewObjects.mention] });
  const { root, map } = render(project(d, undefined, { schema }), { views: [...kit.views, ...review.views] });
  expect(root.querySelector(".mention"), "fixture: the chip is drawn").not.toBeNull();
  const paragraph = root.querySelector("p")!;
  for (const offset of [1, 2]) {
    const point = offsetToDomPoint(d, map, offset);
    expect(point).toEqual({ node: paragraph, offset: offset - 1 });
    expect(domPointToOffset(d, map, point.node, point.offset)).toBe(offset);
  }
});
