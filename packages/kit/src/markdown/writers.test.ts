// A host's own blocks and marks, written by the writers it passes to `toMarkdown`.
import { test, expect } from "vitest";
import {
  addMark, applyOp, createSchema, defineBlock, defineMark, doc, island, marker, pid, text,
  type Doc, type Skip,
} from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kitDefinitions as defaultDefinitions } from "@zettel/test-islands";
import { kit } from "../index.js";
import { markdownWriter, toMarkdown, type MarkdownWriter } from "./from-doc.js";
import { parseMarkdown as parse } from "./parse.js";

const defaultSchema = schemaOf(kit);

const calloutDef = defineBlock("callout", { contains: ["paragraph", "list", "ordered-list"], attrs: { tone: ["info", "warn"] } });
const highlightDef = defineMark("highlight", { expands: true, value: "string" });
const kbdDef = defineMark("kbd", { expands: false });
const schema = createSchema({ name: "host", version: 1, textBlock: "paragraph", use: [defaultDefinitions, calloutDef, highlightDef, kbdDef] });

const calloutMd = markdownWriter(calloutDef, (attrs, body) =>
  `> [!${attrs.tone ?? "info"}]\n` + body.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n"));
const highlightMd = markdownWriter(highlightDef, () => ["==", "=="]);
const colorMd = markdownWriter(highlightDef, (color) => [`{${color}}`, "{/}"]);
const kbdMd = markdownWriter(kbdDef, () => ["<kbd>", "</kbd>"]);

const write = (d: Doc, writers: readonly MarkdownWriter[], s = schema) => {
  const skips: Skip[] = [];
  return { md: toMarkdown(d, { schema: s, writers, onSkip: (k) => skips.push(k) }), skips };
};

// One paragraph holding `body`, with each [from, to, mark, value] put on it (offsets into `body`).
const para = (body: string, ...marks: readonly (readonly [number, number, string, string | true])[]): Doc => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), body));
  marks.forEach(([from, to, name, value], i) => { d = applyOp(d, addMark(d, from + 1, to + 1, name, pid("m", i), value, undefined, schema)); });
  return d;
};

test("a host block holding its own text, nested paragraphs and a list is written by its writer, given its attributes", () => {
  const c = pid("c", 0), l = pid("c", 20);
  const callout = doc(
    marker(c, "callout"), text(pid("c", 1), "Title"),
    marker(pid("c", 10), "paragraph", {}, c), text(pid("c", 11), "one"),
    marker(l, "list", {}, c),
    marker(pid("c", 21), "list-item", {}, l), text(pid("c", 22), "a"),
    marker(pid("c", 30), "list-item", {}, l), text(pid("c", 31), "b"),
    marker(pid("c", 40), "paragraph", {}, c), text(pid("c", 41), "two"),
  );
  const warn = applyOp(callout, addMark(callout, 0, 1, "tone", pid("m", 1), "warn", undefined, schema));
  expect(write(warn, [calloutMd])).toEqual({ md: "> [!warn]\n> Title\n>\n> one\n>\n> - a\n> - b\n>\n> two\n", skips: [] });
  // A stored value the definition does not declare is not handed to the writer.
  const danger = applyOp(callout, addMark(callout, 0, 1, "tone", pid("m", 1), "danger", undefined, schema));
  expect(write(danger, [calloutMd]).md).toMatch(/^> \[!info\]\n/);
});

test("a host block inside a blockquote is written after the quote line, as a blockquote's children always are; inside an unknown container, after its text", () => {
  const q = pid("q", 0), p = pid("q", 10);
  const d = doc(
    marker(q, "blockquote"), text(pid("q", 1), "said"),
    marker(pid("q", 5), "callout", {}, q), text(pid("q", 6), "quoted"),
    marker(p, "panel"), text(pid("q", 11), "Panel"),
    marker(pid("q", 15), "callout", {}, p), text(pid("q", 16), "paneled"),
  );
  expect(write(d, [calloutMd], defaultSchema)).toEqual({
    md: "> said\n\n> [!info]\n> quoted\n\nPanel\n\n> [!info]\n> paneled\n",
    skips: [{ code: "no-markdown-spelling", detail: "block type 'panel'" }],
  });
});

test("a valued host mark is handed its value, a plain one `true`, and neither is reported", () => {
  const d = para("press Enter now", [0, 5, "highlight", "yellow"], [6, 11, "kbd", true]);
  expect(write(d, [colorMd, kbdMd])).toEqual({ md: "{yellow}press{/} <kbd>Enter</kbd> now\n", skips: [] });
});

test("a host mark overlapping bold, and overlapping a link, splits cleanly so delimiters never interleave", () => {
  expect(write(para("abcdef", [0, 3, "highlight", "y"], [2, 5, "bold", true]), [highlightMd]).md).toBe("==ab==**==c==de**f\n");
  expect(write(para("abcdef", [0, 3, "highlight", "y"], [2, 5, "link", "u"]), [highlightMd]).md).toBe("==ab==[==c==de](u)f\n");
});

test("a host mark never puts a delimiter inside inline code: an edge inside it moves out to the code's edge", () => {
  expect(write(para("a code b", [2, 6, "code", true], [0, 8, "highlight", "y"]), [highlightMd]).md).toBe("==a `code` b==\n");
  expect(write(para("a code b", [2, 6, "code", true], [3, 5, "highlight", "y"]), [highlightMd]).md).toBe("a ==`code`== b\n");
  expect(write(para("a code b", [2, 6, "code", true], [0, 4, "highlight", "y"]), [highlightMd]).md).toBe("==a `code`== b\n");
});

test("inside a host mark, the delimiters' own characters are written as is, and other specials escaped only where they would read as Markdown", () => {
  expect(write(para("x *_[== y", [2, 7, "highlight", "y"]), [highlightMd]).md).toBe("x ==*_[==== y\n");
  expect(write(para("a *b* c", [2, 5, "highlight", "y"]), [highlightMd]).md).toBe("a ==\\*b\\*== c\n");
  expect(write(para("a/b c", [4, 5, "kbd", true]), [kbdMd]).md).toBe("a/b <kbd>c</kbd>\n");
});

test("adjacent runs of one host mark with one value get one pair of delimiters", () => {
  // An island splits the runs; so does bold over part of them.
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"), island(pid("a", 8), "thread"), text(pid("a", 9), "cd"));
  d = applyOp(d, addMark(d, 1, 3, "highlight", pid("m", 1), "y", undefined, schema));
  d = applyOp(d, addMark(d, 4, 6, "highlight", pid("m", 2), "y", undefined, schema));
  expect(write(d, [highlightMd]).md).toBe("==abcd==\n");
  expect(write(para("abcd", [0, 4, "highlight", "y"], [1, 2, "bold", true]), [highlightMd]).md).toBe("==a**b**cd==\n");
});

test("built-in marks through fromDoc and serialize: runs of a mark merge, and spans that cross are cut so they nest", () => {
  expect(write(para("npm run", [4, 7, "link", "u"], [0, 7, "code", true]), []).md).toBe("`npm `[`run`](u)\n");
  expect(write(para("babad", [1, 5, "link", "v"], [0, 2, "bold", true]), []).md).toBe("**b**[**a**bad](v)\n");
  expect(write(para("ab", [0, 2, "link", "u"], [1, 2, "bold", true]), []).md).toBe("[a**b**](u)\n");
  expect(write(para("abcd", [0, 1, "bold", true], [1, 3, "italic", true], [3, 4, "code", true]), []).md).toBe("**a**_bc_`d`\n");
});

test("a host mark whose stored value does not fit its writer's definition is reported, once per block, like a mark with no writer", () => {
  const scoreDef = defineMark("score", { expands: true, value: "number" });
  const scoreMd = markdownWriter(scoreDef, (n) => [`{${n}}`, "{/}"]);
  const s = createSchema({ name: "score", version: 1, textBlock: "paragraph", use: [defaultDefinitions, kbdDef, scoreDef] });
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdef"));
  d = applyOp(d, addMark(d, 1, 2, "kbd", pid("m", 1), "yes", undefined, s));
  d = applyOp(d, addMark(d, 3, 4, "score", pid("m", 2), "high", undefined, s));
  d = applyOp(d, addMark(d, 5, 6, "score", pid("m", 3), "low", undefined, s));
  expect(write(d, [kbdMd, scoreMd], s)).toEqual({
    md: "abcdef\n",
    skips: [{ code: "no-markdown-spelling", detail: "mark 'kbd'" }, { code: "no-markdown-spelling", detail: "mark 'score'" }],
  });
  expect(write(para("ab", [0, 1, "highlight", ""]), [highlightMd]).skips).toEqual([{ code: "no-markdown-spelling", detail: "mark 'highlight'" }]);
});

test("adjacent runs of one host mark with different values each get their own delimiters", () => {
  expect(write(para("abcd", [0, 2, "highlight", "yellow"], [2, 4, "highlight", "green"]), [colorMd]).md).toBe("{yellow}ab{/}{green}cd{/}\n");
});

test("an unknown block with no writer keeps its text and what is inside it, reported once", () => {
  const p = pid("p", 0);
  const d = doc(
    marker(p, "panel"), text(pid("p", 1), "Panel"),
    marker(pid("p", 10), "paragraph", {}, p), text(pid("p", 11), "inside"),
  );
  expect(write(d, [])).toEqual({ md: "Panel\n\ninside\n", skips: [{ code: "no-markdown-spelling", detail: "block type 'panel'" }] });
});

test("an empty unknown block writes nothing and is still reported", () => {
  expect(write(doc(marker(pid("p", 0), "panel")), [])).toEqual({ md: "", skips: [{ code: "no-markdown-spelling", detail: "block type 'panel'" }] });
});

test("a host block writer is handed an empty body for an empty block", () => {
  expect(write(doc(marker(pid("c", 0), "callout")), [calloutMd]).md).toBe("> [!info]\n>\n");
});

test("a writer for a type Markdown already spells is not asked: the built-in spelling wins", () => {
  const paragraphMd = markdownWriter(defineBlock("paragraph"), () => "never");
  const boldMd = markdownWriter(defineMark("bold", { expands: true }), () => ["never", "never"]);
  expect(write(para("ab", [0, 1, "bold", true]), [paragraphMd, boldMd])).toEqual({ md: "**a**b\n", skips: [] });
});

// A list item's child that is not a list is written under it as continuation content, indented to
// the item's content column. `parse` does not read that nesting back; each test pins what it reads.
const l = pid("l", 0), i = pid("l", 1);
const inItem = (type: string, body: string, listType = "list") =>
  doc(marker(l, listType), marker(i, "list-item", {}, l), text(pid("l", 2), "item"), marker(pid("l", 10), type, {}, i), text(pid("l", 11), body));
const list = (ordered: boolean, ...texts: string[]) => ({ kind: "list", ordered, items: texts.map((t) => ({ inline: { text: t, spans: [] }, children: [] })) });
const paragraph = (t: string, spans: readonly object[] = []) => ({ kind: "paragraph", inline: { text: t, spans } });

test("a paragraph inside a list item", () => {
  const { md } = write(inItem("paragraph", "x"), [], defaultSchema);
  expect(md).toBe("- item\n\n  x\n");
  expect(parse(md)).toEqual([list(false, "item"), paragraph("x")]);
});

test("a code block inside a list item: every fence line is indented", () => {
  const { md } = write(inItem("code", "let a\nlet b"), [], defaultSchema);
  expect(md).toBe("- item\n\n  ```\n  let a\n  let b\n  ```\n");
  // The indented fence is not read as a fence: one paragraph, all of it an inline code span.
  expect(parse(md)).toEqual([list(false, "item"), paragraph("let a let b", [{ type: "code", from: 0, to: 11 }])]);
});

test("a host block with a writer inside a list item, and an unknown one without", () => {
  const { md } = write(inItem("callout", "x"), [calloutMd], defaultSchema);
  expect(md).toBe("- item\n\n  > [!info]\n  > x\n");
  // The indented `>` lines are not read as a quote: one paragraph holding them.
  expect(parse(md)).toEqual([list(false, "item"), paragraph("> [!info] > x")]);
  expect(write(inItem("panel", "x"), [], defaultSchema)).toEqual({ md: "- item\n\n  x\n", skips: [{ code: "no-markdown-spelling", detail: "block type 'panel'" }] });
});

test("a child followed by a nested list, then a sibling item", () => {
  const n = pid("l", 20);
  const d = doc(
    marker(l, "list"), marker(i, "list-item", {}, l), text(pid("l", 2), "one"),
    marker(pid("l", 10), "paragraph", {}, i), text(pid("l", 11), "p"),
    marker(n, "list", {}, i), marker(pid("l", 21), "list-item", {}, n), text(pid("l", 22), "n"),
    marker(pid("l", 30), "list-item", {}, l), text(pid("l", 31), "two"),
  );
  const { md } = write(d, [], defaultSchema);
  expect(md).toBe("- one\n\n  p\n  - n\n- two\n");
  // The nested item and the sibling are read as one flat list after the paragraph.
  expect(parse(md)).toEqual([list(false, "one"), paragraph("p"), list(false, "n", "two")]);
});

test("an ordered list item's child is indented to its marker's width: 4 for item 10", () => {
  const nine = Array.from({ length: 9 }, (_, k) => [marker(pid("o", 10 * k + 1), "list-item", {}, l), text(pid("o", 10 * k + 2), `${k + 1}`)]).flat();
  const { md } = write(doc(marker(l, "ordered-list"), ...nine, marker(i, "list-item", {}, l), text(pid("l", 2), "item"), marker(pid("l", 10), "paragraph", {}, i), text(pid("l", 11), "x")), [], defaultSchema);
  expect(md).toBe("1. 1\n2. 2\n3. 3\n4. 4\n5. 5\n6. 6\n7. 7\n8. 8\n9. 9\n10. item\n\n    x\n");
  expect(parse(md)).toEqual([list(true, "1", "2", "3", "4", "5", "6", "7", "8", "9", "item"), paragraph("x")]);
});

test("writers are typed from their definitions", () => {
  // @ts-expect-error -- `tone` is "info" | "warn"
  markdownWriter(calloutDef, (attrs) => String(attrs.tone === "danger"));
  // @ts-expect-error -- the callout declares no `size`
  markdownWriter(calloutDef, (attrs) => String(attrs.size));
  // @ts-expect-error -- the highlight's value is a string
  markdownWriter(highlightDef, (value: boolean) => [String(value), ""]);
  // @ts-expect-error -- a plain mark is handed `true`
  markdownWriter(kbdDef, (value: string) => [value, ""]);
  // @ts-expect-error -- a block writer returns a string
  markdownWriter(calloutDef, () => ["a", "b"]);
});
