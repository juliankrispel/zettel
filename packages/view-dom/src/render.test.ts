// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid, applyOp, addMark, island, offsetOf, attributesAt, type PositionId } from "@zettel/model";
import { tableIsland, registerBuiltinIslandsForTest, cellKey } from "@zettel/test-islands";
import { project } from "@zettel/projection";
import type { ProjTree } from "@zettel/projection";
import { render, renderInert, blockTag, safeHref } from "./render.js";
import { getIslandView } from "./islands/island-registry.js";

registerBuiltinIslandsForTest();

test("renders a paragraph block with text content", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d, project(d));
  expect(root.children).toHaveLength(1);
  const p = root.children[0]!;
  expect(p.tagName).toBe("P");
  expect(p.getAttribute("data-z")).toBe("base:0");
  expect(p.textContent).toBe("hi");
});

test("renders a heading marker as h1", () => {
  const d = doc(marker(pid("base", 0), "heading"), text(pid("base", 1), "Title"));
  const { root } = render(d, project(d));
  const h = root.children[0]!;
  expect(h.tagName).toBe("H1");
  expect(h.textContent).toBe("Title");
});

test("renders a details block as native disclosure with its own text in summary", () => {
  const details = pid("base", 0);
  const d = doc(
    marker(details, "details"), text(pid("base", 1), "Why it matters"),
    marker(pid("base", 20), "paragraph", {}, details), text(pid("base", 21), "Hidden body"),
  );
  const { root, map } = render(d, project(d));
  const disclosure = root.querySelector("details")!;
  const summary = disclosure.querySelector(":scope > summary")!;

  expect(disclosure.open).toBe(false);
  expect(summary.textContent).toBe("Why it matters");
  expect(summary.querySelector("[data-z-details-toggle]")?.getAttribute("aria-label")).toBe("Expand details");
  expect(disclosure.querySelector(":scope > p")?.textContent).toBe("Hidden body");
  expect(map.blocks.get(disclosure)!.inlines[0]!.node).toBe(summary.lastChild);
});

test("renders an empty block with a <br> filler", () => {
  const d = doc(marker(pid("base", 0), "paragraph"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.tagName).toBe("P");
  expect(p.getAttribute("data-z")).toBe("base:0");
  expect(p.innerHTML).toBe("<br>");
});

test("renders a two-block doc as sibling block elements in order", () => {
  const d = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
    marker(pid("base", 3), "heading"), text(pid("base", 4), "two"),
  );
  const { root } = render(d, project(d));
  expect(root.children).toHaveLength(2);
  expect(root.children[0]!.tagName).toBe("P");
  expect(root.children[0]!.textContent).toBe("one");
  expect(root.children[1]!.tagName).toBe("H1");
  expect(root.children[1]!.textContent).toBe("two");
});

test("blockTag maps known block types and falls back to p", () => {
  expect(blockTag("paragraph")).toBe("p");
  expect(blockTag("heading")).toBe("h1");
  expect(blockTag("list-item")).toBe("li");
  expect(blockTag("blockquote")).toBe("blockquote");
  expect(blockTag("list")).toBe("ul");
  expect(blockTag("unknown-type")).toBe("p");
});

test("render root is a contenteditable div", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d, project(d));
  expect(root.tagName).toBe("DIV");
  expect(root.getAttribute("contenteditable")).toBe("true");
});

// The property `renderInert` exists to guarantee -- no editable node, at any depth -- is a
// view-dom property first, not only a tools/newsprint/web one: `renderScrub` (the time-machine
// scrub consumer) just calls this function and trusts it. Pinning it HERE, beside `renderInert`
// itself, catches a regression (someone adding a `contenteditable` line to this function, or to
// a block renderer it calls) at the source, in the same file review that would touch the
// function -- rather than relying solely on a downstream consumer's test to notice. Mirrors the
// "render root is a contenteditable div" test directly above it, for the deliberate contrast:
// same doc, same project() call, opposite promise.
test("renderInert produces no contenteditable node, at any depth, and still renders the doc's text", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const root = renderInert(d, project(d));
  expect(root.tagName).toBe("DIV");
  expect(root.getAttribute("contenteditable")).toBeNull();
  expect(root.querySelectorAll("[contenteditable]").length).toBe(0);
  expect(root.textContent).toBe("hi");
});

test("OffsetMap records marker id and ordered inline (node,len) per block", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root, map } = render(d, project(d));
  const p = root.children[0]!;
  const entry = map.blocks.get(p as HTMLElement);
  expect(entry).toBeDefined();
  expect(entry!.markerId).toEqual(pid("base", 0));
  expect(entry!.inlines).toHaveLength(1);
  expect(entry!.inlines[0]!.len).toBe(2);
  expect(entry!.inlines[0]!.node.textContent).toBe("hi");
  // Load-bearing: the mapped node must be the SAME node instance as the actual
  // DOM text node in the tree, not merely one with equal textContent.
  expect(entry!.inlines[0]!.node).toBe(p.childNodes[0]);
});

test("a container block (empty own-text, non-empty children) gets no <br> filler, and children come first", () => {
  // list(L) > item(I1)"a", item(I2)"b" -- the list marker itself has no own inline
  // text but does have children, so it must NOT get a caret-filler <br>.
  const d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "a"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "b"),
  );
  const { root, map } = render(d, project(d));
  expect(root.children).toHaveLength(1);
  const list = root.children[0]!;
  expect(list.tagName).toBe("UL");
  expect(list.getAttribute("data-z")).toBe("a:0");

  // No stray <br> anywhere inside the container.
  expect(list.querySelector("br")).toBeNull();

  // First child element must be the first list-item, not a <br>.
  expect(list.children).toHaveLength(2);
  expect(list.children[0]!.tagName).toBe("LI");
  expect(list.children[0]!.textContent).toBe("a");
  expect(list.children[1]!.tagName).toBe("LI");
  expect(list.children[1]!.textContent).toBe("b");

  // Child blocks are present and mapped in the OffsetMap.
  expect(map.blocks.get(list.children[0] as HTMLElement)).toBeDefined();
  expect(map.blocks.get(list.children[1] as HTMLElement)).toBeDefined();
  expect(map.blocks.get(list.children[0] as HTMLElement)!.markerId).toEqual(pid("a", 1));
  expect(map.blocks.get(list.children[1] as HTMLElement)!.markerId).toEqual(pid("a", 3));
});

test("renders bold/italic marks as canonically-nested <strong>/<em> wrappers", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));
  // offsets: marker@0, a@1, b@2, c@3 (text spans 1..4)
  d = applyOp(d, addMark(d, 2, 3, "bold", pid("base", 5), true)); // bold over "b"
  d = applyOp(d, addMark(d, 3, 4, "bold", pid("base", 6), true)); // bold over "c"
  d = applyOp(d, addMark(d, 3, 4, "italic", pid("base", 7), true)); // italic over "c"
  const { root, map } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.tagName).toBe("P");
  expect(p.textContent).toBe("abc");

  // Structure: bare text "a", <strong>b</strong>, <strong><em>c</em></strong> (strong outside em).
  expect(p.childNodes).toHaveLength(3);
  const [n0, n1, n2] = Array.from(p.childNodes) as [Node, HTMLElement, HTMLElement];
  expect(n0.nodeType).toBe(Node.TEXT_NODE);
  expect(n0.textContent).toBe("a");

  expect(n1.tagName).toBe("STRONG");
  expect(n1.textContent).toBe("b");
  expect(n1.childNodes).toHaveLength(1);
  expect(n1.childNodes[0]!.nodeType).toBe(Node.TEXT_NODE);

  expect(n2.tagName).toBe("STRONG");
  expect(n2.textContent).toBe("c");
  expect(n2.childNodes).toHaveLength(1);
  const em = n2.childNodes[0] as HTMLElement;
  expect(em.tagName).toBe("EM");
  expect(em.childNodes).toHaveLength(1);
  expect(em.childNodes[0]!.nodeType).toBe(Node.TEXT_NODE);

  // OffsetMap records the (nested) TEXT nodes, not the wrappers, in document order.
  const entry = map.blocks.get(p as HTMLElement)!;
  expect(entry.inlines).toHaveLength(3);
  expect(entry.inlines.map((i) => i.len)).toEqual([1, 1, 1]);
  expect(entry.inlines[0]!.node).toBe(n0);
  expect(entry.inlines[1]!.node).toBe(n1.childNodes[0]);
  expect(entry.inlines[2]!.node).toBe(em.childNodes[0]);
  for (const i of entry.inlines) expect(i.node.nodeType).toBe(Node.TEXT_NODE);
});

test("renders an italic-only run as <em> (no <strong>)", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  d = applyOp(d, addMark(d, 1, 3, "italic", pid("base", 5), true)); // italic over "hi"
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.childNodes).toHaveLength(1);
  const em = p.childNodes[0] as HTMLElement;
  expect(em.tagName).toBe("EM");
  expect(em.textContent).toBe("hi");
});

test("renders underline and strikethrough as live semantic <u>/<s> wrappers", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "us"));
  d = applyOp(d, addMark(d, 1, 2, "underline", pid("base", 5), true));
  d = applyOp(d, addMark(d, 2, 3, "strikethrough", pid("base", 6), true));
  const { root } = render(d, project(d));
  const p = root.children[0]!;

  expect(p.innerHTML).toBe("<u>u</u><s>s</s>");
  expect(p.querySelector("del"), "strikethrough is presentation, not a record deletion").toBeNull();
});

test("canonical mark nesting keeps code innermost after underline and strikethrough", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "x"));
  d = applyOp(d, addMark(d, 1, 2, "bold", pid("base", 5), true));
  d = applyOp(d, addMark(d, 1, 2, "underline", pid("base", 6), true));
  d = applyOp(d, addMark(d, 1, 2, "strikethrough", pid("base", 7), true));
  d = applyOp(d, addMark(d, 1, 2, "code", pid("base", 8), true));
  const { root } = render(d, project(d));

  expect(root.children[0]!.innerHTML).toBe("<strong><u><s><code>x</code></s></u></strong>");
});

test("safeHref allows http/https/mailto/relative, blocks script/data schemes", () => {
  expect(safeHref("https://example.com")).toBe("https://example.com");
  expect(safeHref("http://x")).toBe("http://x");
  expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
  expect(safeHref("/rel/path")).toBe("/rel/path");
  expect(safeHref("#frag")).toBe("#frag");
  expect(safeHref("javascript:alert(1)")).toBeUndefined();
  expect(safeHref("JavaScript:alert(1)")).toBeUndefined(); // case
  expect(safeHref("java\tscript:alert(1)")).toBeUndefined(); // control-char obfuscation
  expect(safeHref("  javascript:alert(1)")).toBeUndefined(); // leading whitespace
  expect(safeHref("data:text/html,<script>")).toBeUndefined();
  expect(safeHref("vbscript:msgbox")).toBeUndefined();
  expect(safeHref("")).toBeUndefined();
  expect(safeHref(42)).toBeUndefined(); // non-string
});

test("renders a link mark as a sanitized <a href> wrapping the linked text", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));
  // offsets: marker@0, a@1, b@2, c@3 (text spans 1..4); link "bc" (offsets 2..4)
  d = applyOp(d, addMark(d, 2, 4, "link", pid("base", 5), "https://x"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.textContent).toBe("abc");
  expect(p.childNodes).toHaveLength(2);
  const [n0, n1] = Array.from(p.childNodes) as [Node, HTMLElement];
  expect(n0.nodeType).toBe(Node.TEXT_NODE);
  expect(n0.textContent).toBe("a");
  expect(n1.tagName).toBe("A");
  expect(n1.getAttribute("href")).toBe("https://x");
  expect(n1.textContent).toBe("bc");
});

test("an overlapping link+bold run renders <a href><strong>...</strong></a> (link outside strong)", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("base", 5), true)); // bold over "hi"
  d = applyOp(d, addMark(d, 1, 3, "link", pid("base", 6), "https://y")); // link over "hi"
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.childNodes).toHaveLength(1);
  const a = p.childNodes[0] as HTMLElement;
  expect(a.tagName).toBe("A");
  expect(a.getAttribute("href")).toBe("https://y");
  expect(a.childNodes).toHaveLength(1);
  const strong = a.childNodes[0] as HTMLElement;
  expect(strong.tagName).toBe("STRONG");
  expect(strong.textContent).toBe("hi");
});

test("a link that is only PARTIALLY bold renders as ONE continuous <a>, not multiple adjacent <a> elements", () => {
  // link[1,10) over "linktext" split by projection into three runs -- link / link+bold /
  // link -- since bold only covers the middle "kte". Coalescing must merge all three back
  // under a single shared <a> (link outermost, bold nested inside the middle run).
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "linktext"));
  // offsets: marker@0, text spans 1..9 ("linktext", 8 chars)
  d = applyOp(d, addMark(d, 1, 9, "link", pid("base", 5), "https://z")); // whole text linked
  d = applyOp(d, addMark(d, 4, 7, "bold", pid("base", 6), true)); // "kte" (middle) bold
  const { root, map } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.textContent).toBe("linktext");

  // Exactly ONE <a> element, spanning the whole linked text.
  expect(p.childNodes).toHaveLength(1);
  const a = p.childNodes[0] as HTMLElement;
  expect(a.tagName).toBe("A");
  expect(a.getAttribute("href")).toBe("https://z");
  expect(a.textContent).toBe("linktext");

  // Nested structure inside the single <a>: bare "lin", <strong>kte</strong>, bare "xt".
  expect(a.childNodes).toHaveLength(3);
  const [pre, strong, post] = Array.from(a.childNodes) as [Node, HTMLElement, Node];
  expect(pre.nodeType).toBe(Node.TEXT_NODE);
  expect(pre.textContent).toBe("lin");
  expect(strong.tagName).toBe("STRONG");
  expect(strong.textContent).toBe("kte");
  expect(post.nodeType).toBe(Node.TEXT_NODE);
  expect(post.textContent).toBe("xt");

  // OffsetMap still records each individual TEXT node (three runs), in document order --
  // coalescing changes only the wrapper structure, never which text nodes are tracked.
  const entry = map.blocks.get(p as HTMLElement)!;
  expect(entry.inlines).toHaveLength(3);
  expect(entry.inlines.map((i) => i.node.textContent)).toEqual(["lin", "kte", "xt"]);
});

test("two adjacent runs with DIFFERENT link values render as TWO separate <a> elements", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "onetwo"));
  // offsets: marker@0, text spans 1..7; "one" = 1..4, "two" = 4..7
  d = applyOp(d, addMark(d, 1, 4, "link", pid("base", 5), "https://one"));
  d = applyOp(d, addMark(d, 4, 7, "link", pid("base", 6), "https://two"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.childNodes).toHaveLength(2);
  const [a1, a2] = Array.from(p.childNodes) as [HTMLElement, HTMLElement];
  expect(a1.tagName).toBe("A");
  expect(a1.getAttribute("href")).toBe("https://one");
  expect(a1.textContent).toBe("one");
  expect(a2.tagName).toBe("A");
  expect(a2.getAttribute("href")).toBe("https://two");
  expect(a2.textContent).toBe("two");
});

test("a link run followed by an unlinked run closes the anchor: one <a> then bare text", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "linkplain"));
  // offsets: marker@0, text spans 1..10; "link" = 1..5, "plain" = 5..10 (unlinked)
  d = applyOp(d, addMark(d, 1, 5, "link", pid("base", 5), "https://x"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.childNodes).toHaveLength(2);
  const [a, tail] = Array.from(p.childNodes) as [HTMLElement, Node];
  expect(a.tagName).toBe("A");
  expect(a.getAttribute("href")).toBe("https://x");
  expect(a.textContent).toBe("link");
  expect(tail.nodeType).toBe(Node.TEXT_NODE);
  expect(tail.textContent).toBe("plain");
});

test("a javascript: link renders <a> with NO href attribute but the text is still present", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  d = applyOp(d, addMark(d, 1, 3, "link", pid("base", 5), "javascript:alert(1)"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  const a = p.childNodes[0] as HTMLElement;
  expect(a.tagName).toBe("A");
  expect(a.hasAttribute("href")).toBe(false);
  expect(a.textContent).toBe("hi");
});

// A one-block tree with a live run, a deleted run (deletedBy "B"), and a deleted run
// with NO deletedBy — the three render outcomes the gate pins.
const tree = (): ProjTree => ({
  kind: "root",
  children: [
    {
      kind: "block", blockType: "paragraph", id: pid("m", 0), children: [],
      inline: [
        { kind: "text", text: "live", attrs: {} },
        { kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "B" } },
        { kind: "text", text: "anon", attrs: { deleted: true } },
      ],
    },
  ],
});

test("a deleted TextNode renders inside <del>, coloured by its deleter's slug", () => {
  // A real (empty) Doc, not a stub: `doc` must be Doc-shaped even here, where the ProjTree is
  // hand-built and doesn't correspond to any real backing store -- the empty doc is a
  // legitimate no-op input, not a workaround.
  const { root } = render(doc(), tree());
  const dels = root.querySelectorAll("del");
  expect(dels.length).toBe(2); // the two deleted runs, not the live one
  const withDeleter = root.querySelector("del.del-author-b-1j88139");
  expect(withDeleter).not.toBeNull();
  expect(withDeleter!.textContent).toBe("gone");
});

test("a live TextNode renders NO <del>; a deleted node with no deletedBy renders a bare <del> (no colour class)", () => {
  // See the comment on the previous test: a real empty Doc, not a stub.
  const { root } = render(doc(), tree());
  // live text is not inside any <del>
  const live = [...root.querySelectorAll("p")][0]!;
  expect(live.textContent).toBe("livegoneanon");
  // the anonymous-deleter <del> has NO class
  const anon = [...root.querySelectorAll("del")].find((d) => d.textContent === "anon")!;
  expect(anon.className).toBe("");
  // exactly one classed del
  expect(root.querySelectorAll("del[class]").length).toBe(1);
});

test("a table island renders as a ce=false <table> with ce=true cell hosts keyed by islandId|slotId", () => {
  const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
  const d = doc(
    marker(pid("m", 0), "paragraph"), text(pid("m", 1), "x"),
    tableIsland(T, [R], [C0, C1], {
      [cellKey(R, C0)]: doc(marker(pid("p0", 0), "paragraph"), text(pid("p0", 1), "A")),
      [cellKey(R, C1)]: doc(marker(pid("p1", 0), "paragraph"), text(pid("p1", 1), "B")),
    }),
  );
  const { root } = render(d, project(d));
  const table = root.querySelector("table")!;
  expect(table).not.toBeNull();
  expect(table.getAttribute("contenteditable")).toBe("false");
  const cells = table.querySelectorAll("td");
  expect(cells.length).toBe(2);
  expect(cells[0]!.getAttribute("contenteditable")).toBe("true");
  expect(cells[0]!.getAttribute("data-z-slot")).toBe(`${T.agent}:${T.counter}|${cellKey(R, C0)}`);
  expect(cells[0]!.textContent).toBe("A");
  expect(cells[1]!.getAttribute("data-z-slot")).toBe(`${T.agent}:${T.counter}|${cellKey(R, C1)}`);
  expect(cells[1]!.textContent).toBe("B");
});

test("enumerateHosts cross-capture filter: a foreign island's nested host (same data-z-slot attribute, a DIFFERENT island's zid) inside a table cell is NOT captured as one of the table's own cells", () => {
  const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    tableIsland(T, [R], [C0, C1], {
      [cellKey(R, C0)]: doc(marker(pid("p0", 0), "paragraph"), text(pid("p0", 1), "A")),
      [cellKey(R, C1)]: doc(marker(pid("p1", 0), "paragraph"), text(pid("p1", 1), "B")),
    }),
  );
  const { root } = render(d, project(d));
  const tableEl = root.querySelector("table")!;
  expect(tableEl).not.toBeNull();

  // Inject a FOREIGN host inside a cell -- e.g. a figure's <figcaption> nested in this
  // table cell would carry `data-z-slot="<figureZid>|caption"`. Give it a value that
  // strict-parses to table's OWN 3-part shape but leads with a DIFFERENT island's zid, so
  // a filter that only checks `parts.length === 3` (and not the leading zid) would still
  // wrongly capture it.
  const firstCell = tableEl.querySelector("td")!;
  firstCell.insertAdjacentHTML("beforeend", '<span data-z-slot="zzz:9|foo|bar"></span>');

  const hosts = getIslandView("table")!.binding!.enumerateHosts(tableEl, T);
  expect(hosts.length).toBe(2); // only the table's own two cells
  for (const { host } of hosts) {
    expect(host.tagName).toBe("TD");
    expect(host.getAttribute("data-z-slot")!.startsWith(`${T.agent}:${T.counter}|`)).toBe(true);
  }
});

test("an island type with no registered view facet still renders the ￼ placeholder (unchanged)", () => {
  // "figure" is now a REAL registered type (see figure.test.ts), so use a genuinely
  // unregistered type here to exercise the no-view-facet placeholder path.
  const inner = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "mystery", {}, { caption: inner }));
  const { root } = render(d, project(d));
  expect(root.querySelector("table")).toBeNull();
  const p = root.children[0]!;
  expect(p.textContent).toContain("￼");
});

// --- Shadow containers ----------------------------------------------------------------
//
// A shadow is the reading's containment repair: a real element (so the ol/ul CSS applies
// and the list reads as a list) that corresponds to NO run in the record. The properties
// below are what make wrong-referent use impossible rather than merely discouraged — a
// shadow has no `data-z`, and contributes nothing to the OffsetMap, which is the map every
// selection/caret/write path resolves through.

test("a tombstoned list container renders as a real ordered list around its stranded items", () => {
  const listId = pid("julian", 3888);
  let d = doc(
    marker(listId, "ordered-list"),
    marker(pid("a", 1), "list-item", {}, listId), text(pid("a", 2), "first"),
    marker(pid("a", 3), "list-item", {}, listId), text(pid("a", 4), "second"),
  );
  d = applyOp(d, { op: "splice", deleteIds: [listId], livenessId: pid("t", 900) });

  const { root, map } = render(d, project(d));

  // ONE <ol> at top level, not two bare <li>s escaping the list
  expect(root.children).toHaveLength(1);
  const ol = root.children[0]!;
  expect(ol.tagName).toBe("OL");
  expect(Array.from(ol.children).map((c) => c.tagName)).toEqual(["LI", "LI"]);
  expect(ol.textContent).toBe("firstsecond");

  // It carries no record identity...
  expect(ol.hasAttribute("data-z")).toBe(false);
  expect(ol.getAttribute("data-z-shadow")).toBe("$shadow:a:1");

  // ...and it is invisible to the offset map, so no caret or write can land on it, while
  // its real children remain fully addressable.
  expect(map.blocks.has(ol as HTMLElement)).toBe(false);
  expect(map.blocks.size).toBe(2);
  for (const li of Array.from(ol.children)) expect(map.blocks.has(li as HTMLElement)).toBe(true);
});

test("a well-formed list renders with no shadow element", () => {
  const listId = pid("a", 0);
  const d = doc(
    marker(listId, "ordered-list"),
    marker(pid("a", 1), "list-item", {}, listId), text(pid("a", 2), "x"),
  );
  const { root } = render(d, project(d));
  expect(root.querySelectorAll("[data-z-shadow]")).toHaveLength(0);
  expect(root.children[0]!.getAttribute("data-z")).toBe("a:0");
});

// THE OTHER HALF OF A DIFF READING. A tombstone renders inside <del> (above); text a named write
// ADDED renders inside <ins>, coloured by the same author-slug rule -- so a read-only surface
// showing what changed can show BOTH halves, in place, without a second renderer inventing its
// own paint. Live text outside a change set carries neither attribute and is untouched.
const changedTree = (): ProjTree => ({
  kind: "root",
  children: [
    {
      kind: "block", id: pid("m", 0), blockType: "paragraph", children: [],
      inline: [
        { kind: "text", text: "kept ", attrs: {} },
        { kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "alex" } },
        { kind: "text", text: "new", attrs: { inserted: true, insertedBy: "nik" } },
      ],
    },
  ],
});

test("an inserted TextNode renders inside <ins>, coloured by the seat that added it", () => {
  const { root } = render(doc(), changedTree());

  const ins = root.querySelector("ins.ins-author-nik-3i9g0p");
  expect(ins).not.toBeNull();
  expect(ins!.textContent).toBe("new");
  // The removal keeps its own paint, and the untouched text gets neither.
  expect(root.querySelector("del.del-author-alex-1rpur0l")!.textContent).toBe("gone");
  expect(root.querySelectorAll("ins").length).toBe(1);
});

test("an inserted node with no seat renders a bare <ins>", () => {
  const { root } = render(doc(), {
    kind: "root",
    children: [{
      kind: "block", id: pid("m", 0), blockType: "paragraph", children: [],
      inline: [{ kind: "text", text: "new", attrs: { inserted: true } }],
    }],
  });
  const ins = root.querySelector("ins")!;
  expect(ins.className).toBe("");
  expect(ins.textContent).toBe("new");
});

test("the author class is a valid class token for any agent name", () => {
  const delClassFor = (agent: string): string => {
    const { root } = render(doc(), {
      kind: "root",
      children: [{
        kind: "block", id: pid("m", 0), blockType: "paragraph", children: [],
        inline: [{ kind: "text", text: "gone", attrs: { deleted: true, deletedBy: agent } }],
      }],
    });
    const dels = root.querySelectorAll("del");
    expect(dels).toHaveLength(1);
    return dels[0]!.className;
  };
  const agents = ["cc/perf", "Ada Lovelace", "é", "", "a.b:c"];
  const classes = agents.map(delClassFor);
  for (const c of classes) expect(c).toMatch(/^del-author-[a-z0-9_-]+$/);
  expect(new Set(classes).size).toBe(agents.length); // distinct agents, distinct classes
  expect(agents.map(delClassFor)).toEqual(classes); // the same agent, the same class, every render
  // Names that differ only in characters the slug folds away still differ.
  expect(delClassFor("cc/perf")).not.toBe(delClassFor("cc-perf"));
});

test("a removed block is named on the element, so a surface can show it as gone", () => {
  const { root } = render(doc(), {
    kind: "root",
    children: [
      { kind: "block", id: pid("m", 0), blockType: "paragraph", children: [], inline: [{ kind: "text", text: "here", attrs: {} }] },
      { kind: "block", id: pid("m", 1), blockType: "paragraph", children: [], removed: true,
        inline: [{ kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "nik" } }] },
    ],
  });

  const removed = root.querySelectorAll("[data-z-removed]");
  expect(removed).toHaveLength(1);
  expect(removed[0]!.textContent).toBe("gone");
});

test("a list item with leftover question attributes renders as an ordinary list item", () => {
  // `kind`/`status`/`recommended`/`chosen` are ordinary marks in a record; core view-dom gives
  // them no meaning. Shape: list > item > nested list > two items.
  // Markers on agent "s"; each text run on its own agent, so no text id collides with a marker.
  const item = pid("s", 1), first = pid("s", 3), second = pid("s", 4);
  const plain = doc(
    marker(pid("s", 0), "list"),
    marker(item, "list-item", {}, pid("s", 0)),
    text(pid("t", 0), "Ship it now, or wait?"),
    marker(pid("s", 2), "list", {}, item),
    marker(first, "list-item", {}, pid("s", 2)),
    text(pid("u", 0), "Ship now"),
    marker(second, "list-item", {}, pid("s", 2)),
    text(pid("v", 0), "Wait a week"),
  );
  let marked = plain;
  const marks: readonly (readonly [PositionId, string, unknown])[] = [
    [item, "kind", "question"],
    [item, "status", "open"],
    [first, "recommended", true],
    [second, "chosen", true],
  ];
  marks.forEach(([id, type, value], i) => {
    const off = offsetOf(marked, id)!;
    marked = applyOp(marked, addMark(marked, off, off + 1, type, pid("m", i), value));
  });
  // Fixture check: each marker really carries its marks.
  expect(attributesAt(marked, offsetOf(marked, item)!)).toMatchObject({ kind: "question", status: "open" });
  expect(attributesAt(marked, offsetOf(marked, first)!)).toMatchObject({ recommended: true });
  expect(attributesAt(marked, offsetOf(marked, second)!)).toMatchObject({ chosen: true });

  const { root } = render(marked, project(marked));
  const li = root.querySelector<HTMLElement>('[data-z="s:1"]')!;
  expect(li.tagName).toBe("LI");
  const all = [li, ...li.querySelectorAll("*")];
  const cardAttrs = all.flatMap((el) => [...el.attributes].map((a) => a.name))
    .filter((name) => name.startsWith("data-z-card") || name.startsWith("data-z-question")
      || name.startsWith("data-z-option") || name === "data-z-chosen" || name === "data-z-recommended");
  expect(cardAttrs).toEqual([]);
  expect(li.querySelectorAll("button")).toHaveLength(0);
  expect(li.textContent).toBe("Ship it now, or wait?Ship nowWait a week");
  // And it is byte-for-byte the render of the same list without those marks.
  expect(root.innerHTML).toBe(render(plain, project(plain)).root.innerHTML);
});
