// @vitest-environment jsdom
// `fromMarkdown`: the document a paste of the same Markdown into an empty editor makes, read with
// no editor on the page. Core's `fromHtml` is in packages/editor/src/from-html.test.ts.
import { test, expect, afterEach } from "vitest";
import { table } from "@zettel/island-table";
import { figure, file } from "@zettel/island-figure";
import { createEditor, fromHtml as coreFromHtml, toHtml as coreToHtml, type Doc, type Vocabulary } from "@zettel/editor";
import { outline } from "@zettel/editor/testing";
import { fromMarkdown, kit, toMarkdown } from "./index.js";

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
