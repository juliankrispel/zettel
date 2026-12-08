// @vitest-environment jsdom
// `fromHtml` and `fromMarkdown`: the document a paste of the same content into an empty editor
// makes, read with no editor on the page.
import { test, expect, afterEach } from "vitest";
import { table } from "@zettel/island-table";
import { figure, file } from "@zettel/island-figure";
import { fromMarkdown, kit, toMarkdown } from "@zettel/kit";
import { createEditor, defineMark, fromHtml as coreFromHtml, toHtml as coreToHtml, serialize, view, type Doc, type Vocabulary } from "./index.js";
import { outline, doc, marker, text, island, inlineObject, pid } from "./testing.js";

// Read and written with the kit's vocabulary and the island views unless a test names another.
const withIslands: Vocabulary = { ...kit, views: [...kit.views, table, figure, file] };
const fromHtml = (html: string, vocabulary: Vocabulary = withIslands): Doc => coreFromHtml(html, vocabulary);
const toHtml = (d: Doc): string => coreToHtml(d, withIslands);
const shape = (d: Doc): string => outline(createEditor({ ...withIslands, doc: d }));

afterEach(() => { document.body.replaceChildren(); window.getSelection()?.removeAllRanges(); });

// What a user gets pasting `html` (with `text` beside it) into an empty mounted editor.
const pastedByHand = (text: string, html: string): Doc => {
  const el = document.body.appendChild(document.createElement("div"));
  const editor = createEditor({ ...withIslands, peer: "hand" }).mount(el);
  const p = el.querySelector("p")!;
  window.getSelection()!.setBaseAndExtent(p, 0, p, 0);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (t: string) => t === "text/plain" ? text : t === "text/html" ? html : "" } });
  el.dispatchEvent(event);
  const d = editor.doc;
  editor.destroy();
  return d;
};

const HTML = [
  "<h1>Title</h1>",
  '<p><strong>Bold</strong>, <em>italic</em>, <u>underline</u>, <s>strike</s>, <code>code</code> and <a href="https://example.com">a link</a>.</p>',
  "<h2>Lists</h2>",
  "<ul><li><p>A bullet</p><ul><li><p>Nested</p></li></ul></li><li><p>Another</p></li></ul>",
  "<ol><li><p>First</p></li><li><p>Second</p></li></ol>",
  '<ul><li><input type="checkbox" checked><p>Done</p></li><li><input type="checkbox"><p>Open</p></li></ul>',
  "<h3>Blocks</h3>",
  "<blockquote>A quotation</blockquote>",
  '<pre><code class="language-ts">const x = 1;</code></pre>',
  "<details><summary>Summary</summary><p>Hidden</p></details>",
].join("");

const SHAPE = [
  'heading "Title"',
  'paragraph "Bold, italic, underline, strike, code and a link."',
  'heading-2 "Lists"',
  "list",
  '  list-item "A bullet"',
  "    list",
  '      list-item "Nested"',
  '  list-item "Another"',
  "ordered-list",
  '  list-item "First"',
  '  list-item "Second"',
  "list",
  '  list-item[checked=true] "Done"',
  '  list-item[checked=false] "Open"',
  'heading-3 "Blocks"',
  'blockquote "A quotation"',
  'code[lang=ts] "const x = 1;"',
  'details "Summary"',
  '  paragraph "Hidden"',
].join("\n");

test("fromHtml reads HTML as a paste into an empty editor does, with no editor on the page", () => {
  const d = fromHtml(HTML);
  expect(document.body.childNodes.length).toBe(0);
  expect(shape(d)).toBe(SHAPE);
  for (const mark of ["<strong>Bold</strong>", "<em>italic</em>", "<u>underline</u>", "<s>strike</s>", "<code>code</code>", '<a href="https://example.com">a link</a>']) expect(toHtml(d)).toContain(mark);
  const byHand = pastedByHand("", HTML);
  expect(shape(d)).toBe(shape(byHand));
  expect(toHtml(d)).toBe(toHtml(byHand));
});

test("GAP: an element paste reads as nothing still makes a block, as a real paste does", () => {
  expect(shape(fromHtml("<p>a</p><script>x()</script>"))).toBe('paragraph "a"\nparagraph');
});

test("no block is left over from the editor's own empty block", () => {
  // Blocks, inline-only content, and content ending in an island all leave no empty block behind.
  expect(shape(fromHtml("<p>one</p><p>two</p>"))).toBe('paragraph "one"\nparagraph "two"');
  expect(shape(fromHtml("<b>bold</b> words"))).toBe('paragraph "bold words"');
  expect(shape(fromHtml("<p>before</p><table><tr><td>cell</td></tr></table>"))).toBe('paragraph "before"\nparagraph "{table}"');
  expect(shape(fromMarkdown("# one\n\ntwo"))).toBe('heading "one"\nparagraph "two"');
});

test("the same input gives the same document every time", () => {
  expect(serialize(fromHtml(HTML))).toBe(serialize(fromHtml(HTML)));
  expect(serialize(fromMarkdown("# a\n\n- b"))).toBe(serialize(fromMarkdown("# a\n\n- b")));
});

test("empty or whitespace input gives the document an editor with no doc starts with", () => {
  const blank = shape(createEditor(kit).doc);
  expect(blank).toBe("paragraph");
  for (const input of ["", "   ", "\n\n"]) {
    expect(shape(fromHtml(input))).toBe(blank);
    expect(shape(fromMarkdown(input))).toBe(blank);
  }
});

test("HTML that is not rich is its text, as a plain paste lands it, and not Markdown", () => {
  expect(shape(fromHtml("just words"))).toBe('paragraph "just words"');
  // Its spaces are kept, except the leading ones, which the HTML parser drops before the body.
  expect(shape(fromHtml("  just text  "))).toBe('paragraph "just text  "');
  expect(shape(fromHtml("# x"))).toBe('paragraph "# x"');
  // A script's, style's, noscript's or template's source is not text; a <br> is a line break.
  expect(shape(fromHtml("hello<script>alert(1)</script><style>p{}</style><noscript>n</noscript><template>t</template>"))).toBe('paragraph "hello"');
  expect(shape(fromHtml("one<br>two"))).toBe('paragraph "one"\nparagraph "two"');
});

test("fromHtml and fromMarkdown refuse the views an editor refuses", () => {
  const glow = view(defineMark("glow", { expands: false }), () => document.createElement("span"));
  const other = view(defineMark("glow", { expands: false, value: "string" }), () => document.createElement("span"));
  for (const read of [fromHtml, fromMarkdown]) {
    expect(() => read("x", { ...kit, views: [...kit.views, glow, other] })).toThrow('schema: two definitions named "glow"');
    expect(() => read("x", { ...kit, views: [...kit.views, glow, glow] })).toThrow('mount: mark "glow" is listed twice');
  }
});

test("fromHtml(toHtml(d)) keeps the built-in blocks and marks", () => {
  const d = fromHtml(HTML);
  const back = fromHtml(toHtml(d));
  expect(shape(back)).toBe(shape(d));
  expect(toHtml(back)).toBe(toHtml(d));
});

test("fromMarkdown reads Markdown as a paste of recognised Markdown does", () => {
  const md = "# Title\n\n**Bold**, *italic*, ~~strike~~, `code` and [a link](https://example.com).\n\n- A bullet\n  - Nested\n- Another\n\n1. First\n2. Second\n\n- [x] Done\n- [ ] Open\n\n> A quotation\n\n```ts\nconst x = 1;\n```";
  const d = fromMarkdown(md);
  expect(shape(d)).toBe(SHAPE.split("\n").filter((line) => !/^(heading-2|heading-3|details|  paragraph "Hidden")/.test(line)).join("\n").replace("underline, strike", "strike"));
  const byHand = pastedByHand(md, "");
  expect(shape(d)).toBe(shape(byHand));
  expect(toHtml(d)).toBe(toHtml(byHand));
});

test("Markdown a paste would land as plain text is still read as Markdown", () => {
  expect(shape(fromMarkdown("one\n\ntwo"))).toBe('paragraph "one"\nparagraph "two"');
});

test("fromMarkdown(toMarkdown(d)) keeps the shapes Markdown spells", () => {
  const d = fromHtml(HTML.replace(/<details>.*<\/details>/, ""));
  const back = fromMarkdown(toMarkdown(d));
  expect(shape(back)).toBe(shape(d));
  expect(toHtml(back)).toBe(toHtml(d));
  // Markdown has no details: `toMarkdown` writes its summary and body as paragraphs.
  expect(shape(fromMarkdown(toMarkdown(fromHtml("<details><summary>S</summary><p>H</p></details>"))))).toBe('paragraph "S"\nparagraph "H"');
});

// Pinned gaps, as they are: what paste cannot read today.
test("GAP: a table and a figure as they draw themselves, and a mention, do not come back", () => {
  const cell = (s: string): Doc => doc(marker(pid("c", 1), "paragraph"), text(pid("c", 2), s));
  const d = doc(
    marker(pid("x", 1), "paragraph"), text(pid("x", 2), "A "), inlineObject(pid("x", 3), "mention", { seat: "ada" }),
    marker(pid("x", 4), "paragraph"), island(pid("x", 5), "table", {}, { rows: doc(marker(pid("r", 1), "paragraph")), columns: doc(marker(pid("k", 1), "paragraph")), "r:1|k:1": cell("cell") }),
    marker(pid("x", 6), "paragraph"), island(pid("x", 7), "figure", {}, { media: doc(), caption: cell("caption") }),
  );
  expect(shape(d)).toBe('paragraph "A {mention}"\nparagraph "{table}"\nparagraph "{figure}"');
  // The mention comes back as its text; the figure (with no asset image) as its caption. The table
  // comes back, but `toHtml` draws an island inside its host `<p>`, which an HTML parser closes
  // before the `<table>` and `<figure>`, so each brings an empty paragraph before and after it.
  expect(shape(fromHtml(toHtml(d)))).toBe('paragraph "A @ada"\nparagraph\nparagraph "{table}"\nparagraph\nparagraph "caption"\nparagraph');
});
