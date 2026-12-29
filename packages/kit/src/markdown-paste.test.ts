// @vitest-environment jsdom
// `markdownPaste` through `createEditor` with the kit, whose paste list is `[markdownPaste, defaultPaste()]`:
// rich HTML wins, else recognised Markdown, else plain text -- the order the base had inside
// view-dom. The tests that pasted Markdown through bare `mount` moved here.
import { test, expect, beforeEach, afterEach } from "vitest";
import { apply, defineMark, doc, marker, materialize, pid, setIslandAttr, text, tx, type Doc, type IslandRun } from "@zettel/model";
import { rootBlocks, type BlockNode } from "@zettel/projection";
import { project } from "@zettel/test-islands/bound";
import { blocks, fromMarkdown, kit, markdownPaste, toMarkdown } from "./index.js";
import { cellKey, table, tableIsland } from "@zettel/island-table";
import { figure } from "@zettel/island-figure";
import { view } from "@zettel/view-dom";
import { createEditor, type Editor } from "@zettel/editor";

let root: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  root.remove();
});

const open = (d: Doc, opts: Parameters<typeof createEditor>[0] = {}): Editor => {
  editor?.destroy();
  root.replaceChildren();
  editor = createEditor({ ...kit, views: [...kit.views, table, figure], ...opts, doc: d }).mount(root);
  return editor;
};

const firePaste = (plain: string, html = "", host: HTMLElement = root): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  host.dispatchEvent(event);
};

// A collapsed caret `offset` characters into the first text of `el`, or at its start when it has none.
const caretIn = (el: Element, offset: number): void => {
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};

const drawn = (el: Element = root): string => {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("*")) {
    for (const name of [...node.getAttributeNames()]) if (name.startsWith("data-z") || name === "contenteditable" || name === "id") node.removeAttribute(name);
  }
  return copy.innerHTML;
};

const shapeOf = (d: Doc): string[] => {
  const out: string[] = [];
  const walk = (b: BlockNode, depth: number): void => {
    const inline = b.inline.map((i) => i.kind === "text" ? i.text : i.kind === "island" ? `[${i.islandType}]` : "?").join("");
    out.push(`${"  ".repeat(depth)}${b.blockType} ${inline}`.trimEnd());
    for (const child of b.children) walk(child, depth + 1);
  };
  for (const b of rootBlocks(project(d))) walk(b, 0);
  return out;
};
const islandRuns = (d: Doc): IslandRun[] => [...d.store.runs()].filter((r): r is IslandRun => r.kind === "island");

const ASSET = `assets/${"a".repeat(64)}.png`;
const paraDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
const emptyParaDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"));
const listDoc = (): Doc => doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"));
const todoDoc = (): Doc => apply(listDoc(), tx({ origin: "seed", peer: "s" }, setIslandAttr(pid("a", 1), "checked", false, pid("s", 0))));
const quoteDoc = (): Doc => doc(marker(pid("q", 0), "blockquote"), marker(pid("q", 1), "paragraph", {}, pid("q", 0)), text(pid("q", 2), "quoted"));
const cellDoc = (): Doc => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell"));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell }));
};
// Paragraphs and nothing else, drawn by the kit's paragraph view.
const paragraphsOnly = { textBlock: blocks.paragraph, views: kit.views.filter((v) => v.definition === blocks.paragraph) };

// ---------------------------------------------------------------- the base's results, by place

test("markdown pasted in a list item: its blocks are items of that list, the first joining the caret's", () => {
  open(listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("**b** one\n\n- two\n- three");
  expect(drawn()).toBe("<ul><li>aaa<strong>b</strong> one</li><li>two</li><li>three</li></ul>");
});

test("markdown pasted in a quote: its blocks are the quote's, after the quote's own text", () => {
  open(quoteDoc());
  caretIn(root.querySelector("blockquote p")!, 6);
  firePaste("# T\n\n**b**");
  expect(drawn()).toBe("<blockquote><p>quoted</p><h1>T</h1><p><strong>b</strong></p></blockquote>");
});

test("markdown pasted in a table cell: its blocks are the cell's", () => {
  open(cellDoc());
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("**b**\n\n- one\n- two", "", td);
  expect(drawn(td)).toBe("<p>cell</p><p><strong>b</strong></p><ul><li>one</li><li>two</li></ul>");
});

// Slice 4c: the pasted list's marker is dropped and the first item joins, so every mark after them moves back two.
test("a bold word in the second item of a pasted list, pasted into a list item in a table cell, is bold on its own characters", () => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "list"), marker(pid("n", 0), "list-item", {}, pid("m", 0)), text(pid("x", 0), "cell"));
  for (const [plain, html] of [["- one\n- t **two**", ""], ["one\nt two", "<ul><li>one</li><li>t <b>two</b></li></ul>"]] as const) {
    open(doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell })));
    const td = root.querySelector<HTMLElement>("td")!;
    caretIn(td.querySelector("li")!, 2);
    firePaste(plain, html, td);
    expect(drawn(td)).toBe("<ul><li>ceone</li><li>t <strong>two</strong></li><li>ll</li></ul>");
  }
});

// ---------------------------------------------------------------- the order: markdown before the default's plain text

// `defaultPaste()` listed first would land each of these as plain lines of the caret's kind
// (verified: each fails under `[defaultPaste(), markdownPaste]`). A quote whose text sits in a
// paragraph does not discriminate: the caret block there is the paragraph.
test("a markdown task list pasted in a todo item is read as Markdown: the items keep their own boxes", () => {
  open(todoDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("- one\n- [x] **two**");
  expect(shapeOf(editor!.doc)).toEqual(["list", "  list-item aaaone", "  list-item two"]);
  expect([...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.checked)).toEqual([false, true]);
  expect(root.querySelector("strong")!.textContent).toBe("two");
});

test("multi-line markdown pasted in a quote that holds its text itself is read as Markdown", () => {
  open(doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted")));
  caretIn(root.querySelector("blockquote")!, 6);
  firePaste("# T\n\n**b**");
  // Slice 4c: the quote's own text stays its own, not moved into a paragraph.
  expect(drawn()).toBe("<blockquote>quoted<h1>T</h1><p><strong>b</strong></p></blockquote>");
});

test("a nested markdown list pasted in a list item is read as Markdown, not trimmed into flat lines", () => {
  open(listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("- a\n  - b");
  expect(shapeOf(editor!.doc)).toEqual(["list", "  list-item aaaa", "    list", "      list-item b"]);
});

test("rich HTML beside markdown-looking text: the HTML is read, not the Markdown", () => {
  open(paraDoc());
  caretIn(root.querySelector("p")!, 5);
  firePaste("**b**", "<i>x</i>");
  expect(drawn()).toBe("<p>hello<em>x</em></p>");
});

// Both handlers read the HTML (`markdownPaste` through `richHtml`), so each reports the throw;
// with `defaultPaste()` alone it is reported once.
test("a view that throws reading the HTML beside markdown text is reported once per handler that reads it, and the plain text lands", () => {
  const highlight = defineMark("highlight", { expands: true });
  const throws = view(highlight, () => document.createElement("mark"), { fromHtml: () => { throw new Error("view threw"); } });
  const skips: string[] = [];
  open(paraDoc(), { views: [...kit.views, throws], onSkip: (skip) => skips.push(skip.code) });
  caretIn(root.querySelector("p")!, 5);
  firePaste("**b**", "<mark>b</mark>");
  expect(skips).toEqual(["hook-threw", "hook-threw"]);
  expect(drawn()).toBe("<p>hello**b**</p>");
});

test("`paste: [markdownPaste]` alone with rich HTML beside markdown-looking text: markdown passes, and the plain text lands", () => {
  open(paraDoc(), { paste: [markdownPaste] });
  caretIn(root.querySelector("p")!, 5);
  firePaste("**b**", "<i>x</i>");
  expect(drawn()).toBe("<p>hello**b**</p>");
});

// ---------------------------------------------------------------- moved from view-dom

test("inline Markdown paste keeps the current block and applies its marks", () => {
  open(paraDoc());
  caretIn(root.querySelector("p")!, 5);
  firePaste(" **bold** and *italic*");

  expect(root.querySelector("p")!.textContent).toBe("hello bold and italic");
  expect(root.querySelector("strong")!.textContent).toBe("bold");
  expect(root.querySelector("em")!.textContent).toBe("italic");
  expect(root.querySelectorAll("p")).toHaveLength(1);
});

test("Markdown paste converts syntax into rich blocks instead of inserting delimiters", () => {
  open(emptyParaDoc());
  caretIn(root.querySelector("p")!, 0);
  firePaste(`# Title\n\nA **bold** [link](https://example.com).\n\n- [ ] one\n- [x] two\n\n![diagram](${ASSET})`);

  expect([...root.children].map((el) => el.tagName)).toEqual(["H1", "P", "UL", "P"]);
  expect(root.querySelector("h1")!.textContent).toBe("Title");
  expect(root.querySelector("strong")!.textContent).toBe("bold");
  expect(root.querySelector("a")!.getAttribute("href")).toBe("https://example.com");
  expect([...root.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two"]);
  expect([...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.checked)).toEqual([false, true]);
  expect(root.querySelector("img")!.getAttribute("src")).toBe(ASSET);
  expect(root.querySelector("img")!.alt).toBe("diagram");
  expect(root.textContent).not.toContain("**");

  editor!.undo();
  expect([...root.children].map((el) => el.tagName)).toEqual(["P"]);
  expect(root.querySelector("p")!.innerHTML).toBe("<br>");
});

test("a Markdown image pastes as the figure the HTML paste stores with figure listed, and as its source line without", () => {
  open(emptyParaDoc());
  caretIn(root.querySelector("p")!, 0);
  firePaste(`![diagram](${ASSET})`);
  const [run] = islandRuns(editor!.doc);
  expect(run!.islandType).toBe("figure");
  expect(run!.props).toEqual({ src: ASSET, alt: "diagram" });
  expect(Object.keys(run!.slots).sort()).toEqual(["caption", "media"]);

  open(emptyParaDoc(), { views: kit.views });
  caretIn(root.querySelector("p")!, 0);
  firePaste(`![diagram](${ASSET})`);
  expect(shapeOf(editor!.doc)).toEqual([`paragraph ![diagram](${ASSET})`]);
  expect(islandRuns(editor!.doc)).toEqual([]);
});

test("an unclaimed Markdown image keeps its source as written, a web address and an empty alt too, pasted or read", () => {
  const lines = ["![logo](https://example.com/logo.png)", "![](https://example.com/a.png)"];
  for (const line of lines) {
    open(emptyParaDoc(), { views: kit.views });
    caretIn(root.querySelector("p")!, 0);
    firePaste(line);
    expect(shapeOf(editor!.doc)).toEqual([`paragraph ${line}`]);
    expect(shapeOf(fromMarkdown(line))).toEqual([`paragraph ${line}`]);
  }
  // Among other lines, the image line is kept as its own paragraph.
  open(emptyParaDoc(), { views: kit.views });
  caretIn(root.querySelector("p")!, 0);
  firePaste(`# Title\n\n${lines[0]}`);
  expect(shapeOf(editor!.doc)).toEqual(["heading Title", `paragraph ${lines[0]}`]);
});

test("a Markdown image pasted into a list item is the same figure with figure listed, and its source line without", () => {
  open(listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste(`![diagram](${ASSET})`);
  const [run] = islandRuns(editor!.doc);
  expect(run!.props).toEqual({ src: ASSET, alt: "diagram" });
  expect(Object.keys(run!.slots).sort()).toEqual(["caption", "media"]);
  // The island's host is an item of the list, never joining the caret's item.
  expect(shapeOf(editor!.doc)).toEqual(["list", "  list-item aaa", "  list-item [figure]"]);

  // Slice 4c: the source line is a block the list cannot hold, so it joins the caret's item.
  open(listDoc(), { views: kit.views });
  caretIn(root.querySelector("li")!, 3);
  firePaste(`![diagram](${ASSET})`);
  expect(islandRuns(editor!.doc)).toEqual([]);
  expect(shapeOf(editor!.doc)).toEqual(["list", `  list-item aaa![diagram](${ASSET})`]);
});

test("a pasted Markdown image exports back as the same Markdown line", () => {
  open(emptyParaDoc());
  caretIn(root.querySelector("p")!, 0);
  firePaste(`![diagram](${ASSET})`);
  expect(toMarkdown(editor!.doc, { schema: editor!.schema })).toBe(`![diagram](${ASSET})\n`);
});

test("GFM Markdown tables paste as table islands when table view is present, and stay literal otherwise", () => {
  open(emptyParaDoc());
  caretIn(root.querySelector("p")!, 0);
  firePaste("| **heading** | other |\n| --- | --- |\n| value | value |");
  expect(root.querySelector("table")).not.toBeNull();
  expect(root.querySelector("table strong")?.textContent).toBe("heading");

  // Without the table view registered, keep the raw Markdown lines verbatim.
  open(emptyParaDoc(), { views: kit.views });
  caretIn(root.querySelector("p")!, 0);
  firePaste("| **heading** | other |\n| --- | --- |\n| value | value |");
  expect(root.querySelector("table")).toBeNull();
  expect(root.textContent).toContain("**heading**");
  expect(root.textContent).toContain("| --- | --- |");
});

test("with a schema that has no heading, a pasted `# x` is a text block reading \"x\"", () => {
  open(emptyParaDoc(), paragraphsOnly);
  caretIn(root.firstElementChild!, 0);
  firePaste("# x");
  expect([...editor!.doc.store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [r.markerType] : [])).toEqual(["paragraph"]);
  expect(drawn()).toBe("<p>x</p>");
});

test("KNOWN LIMIT: a markdown list under a schema without lists is an empty text block holding the items", () => {
  open(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x")), paragraphsOnly);
  caretIn(root.firstElementChild!, 1);
  firePaste("- a\n- b");

  const runs = [...editor!.doc.store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [[r.markerType, r.parent === undefined ? "root" : "child"]] : r.kind === "text" && !r.deleted ? [[r.text]] : []);
  expect(runs).toEqual([["paragraph", "root"], ["x"], ["paragraph", "root"], ["paragraph", "child"], ["a"], ["paragraph", "child"], ["b"]]);
});

for (const nested of [false, true]) {
  for (const body of ["", "before after"]) {
    test(`markdown headline paste stays inside a ${nested ? "container" : "leaf"} quote with ${body ? "text" : "no text"}, including undo/redo`, () => {
      const q = pid("q", 0);
      open(doc(
        marker(q, "blockquote"),
        ...(nested ? [marker(pid("q", 1), "paragraph", {}, q)] : []),
        ...(body ? [text(pid("q", 2), body)] : []),
        marker(pid("q", 30), "paragraph"), text(pid("q", 31), "outside"),
      ));
      caretIn(root.querySelector(nested ? "blockquote > p" : "blockquote")!, body ? 7 : 0);
      const before = materialize(editor!.doc);
      firePaste("## Headline");
      expect(root.querySelectorAll("blockquote")).toHaveLength(1);
      expect(root.querySelector("blockquote h2")?.textContent).toBe("Headline");
      expect(root.querySelector("blockquote")?.textContent).toBe(body ? "before Headlineafter" : "Headline");
      expect(root.lastElementChild?.textContent).toBe("outside");
      const after = materialize(editor!.doc);
      editor!.undo();
      expect(materialize(editor!.doc)).toBe(before);
      expect(root.querySelector("blockquote")?.textContent).toBe(body);
      editor!.redo();
      expect(materialize(editor!.doc)).toBe(after);
      expect(root.querySelector("blockquote h2")?.textContent).toBe("Headline");
    });
  }
}
