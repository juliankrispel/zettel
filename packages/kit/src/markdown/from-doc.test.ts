// M2.5 Task 4 — the exit. `fromDoc` turns a record into the Block[] `serialize` already
// knows how to write, which is what finally lets a document LEAVE a record.
//
// The load-bearing half is not the happy path: it is what happens to the things markdown
// cannot say. A record holds comment threads, gloss handles, decorations — none of which
// are prose. Dropping them silently would make the export quietly lossy in a way nobody
// notices until they diff a file against the record it came from, so every one of them is
// REPORTED through the skip sink. That is G-11.
import { test, expect } from "vitest";
import { doc, marker, text, pid, applyOp, island, inlineObject, createSchema, defineMark, type Skip } from "@zettel/model";
import { addMark, fromDoc } from "@zettel/test-islands/bound";
import { kitDefinitions } from "@zettel/test-islands";
import { serialize } from "./serialize.js";
import { parseMarkdown } from "./parse.js";
import { markdownWriter, toMarkdown } from "./from-doc.js";

const collect = (d: Parameters<typeof fromDoc>[0]) => {
  const skips: Skip[] = [];
  const blocks = fromDoc(d, (s) => skips.push(s));
  return { blocks, skips, md: serialize(blocks) };
};

test("a heading, a paragraph and a bullet list come back in reading order", () => {
  const listId = pid("a", 20);
  const d = doc(
    marker(pid("a", 0), "heading"), text(pid("a", 1), "Title"),
    marker(pid("a", 10), "paragraph"), text(pid("a", 11), "Prose."),
    marker(listId, "list"),
    marker(pid("a", 21), "list-item", {}, listId), text(pid("a", 22), "one"),
    marker(pid("a", 30), "list-item", {}, listId), text(pid("a", 31), "two"),
  );
  const { blocks, md, skips } = collect(d);
  expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list"]);
  expect(md).toBe("# Title\n\nProse.\n\n- one\n- two\n");
  expect(skips).toEqual([]);
});

test("a heading-3 block exports as an h3 markdown heading", () => {
  const d = doc(marker(pid("a", 0), "heading-3"), text(pid("a", 1), "Minor"));
  expect(collect(d).md).toBe("### Minor\n");
});

test("an ordered list exports as an ordered list, renumbered from 1", () => {
  const listId = pid("a", 20);
  const d = doc(
    marker(listId, "ordered-list"),
    marker(pid("a", 21), "list-item", {}, listId), text(pid("a", 22), "first"),
    marker(pid("a", 30), "list-item", {}, listId), text(pid("a", 31), "second"),
  );
  expect(collect(d).md).toBe("1. first\n2. second\n");
});

test("task-list checked state exports from marks on list-item markers", () => {
  const listId = pid("a", 20);
  let d = doc(
    marker(listId, "list"),
    marker(pid("a", 21), "list-item", {}, listId), text(pid("a", 22), "open"),
    marker(pid("a", 30), "list-item", {}, listId), text(pid("a", 31), "done"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), false));
  d = applyOp(d, addMark(d, 6, 7, "checked", pid("m", 2), true));
  expect(collect(d).md).toBe("- [ ] open\n- [x] done\n");
});

test("marks fold back into spans: bold, italic, underline, strikethrough, code and a link", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdef"));
  d = applyOp(d, addMark(d, 1, 2, "bold", pid("m", 1), true));
  d = applyOp(d, addMark(d, 2, 3, "italic", pid("m", 2), true));
  d = applyOp(d, addMark(d, 3, 4, "underline", pid("m", 3), true));
  d = applyOp(d, addMark(d, 4, 5, "strikethrough", pid("m", 4), true));
  d = applyOp(d, addMark(d, 5, 6, "code", pid("m", 5), true));
  d = applyOp(d, addMark(d, 6, 7, "link", pid("m", 6), "https://x.test"));
  expect(collect(d).md).toBe("**a**_b_<u>c</u>~~d~~`e`[f](https://x.test)\n");
});

test("a mark spanning an ISLAND coalesces into ONE span, not two", () => {
  // The case coalesce actually exists for. Two adjacent bold marks over neighbouring
  // characters do NOT reach fromDoc as two nodes — segment.ts already seam-merges
  // same-attrs runs, so that fixture proves nothing (measured: removing coalesce left
  // it green). An island BETWEEN two bold runs does split them, and because the island
  // contributes no text, the two halves are adjacent in the block's own offset space.
  // Without coalesce this exports as `**ab****cd**`.
  let d = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "ab"),
    island(pid("a", 8), "thread"),
    text(pid("a", 9), "cd"),
  );
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("m", 1), true));
  d = applyOp(d, addMark(d, 4, 6, "bold", pid("m", 2), true));
  expect(collect(d).md).toBe("**abcd**\n");
});

test("a fence exports with its lang, read from the marker's own attribute", () => {
  // The `lang` mark M2.5 Task 8 writes. Nothing RENDERS it (BlockNode carries no attrs),
  // so this is the first consumer — the serializer reads the Doc, not the tree.
  let d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "const x = 1\nconst y = 2"));
  d = applyOp(d, addMark(d, 0, 1, "lang", pid("m", 1), "ts"));
  expect(collect(d).md).toBe("```ts\nconst x = 1\nconst y = 2\n```\n");
});

test("a fence with no lang exports a bare fence", () => {
  const d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "plain"));
  expect(collect(d).md).toBe("```\nplain\n```\n");
});

test("a blockquote exports as one", () => {
  const d = doc(marker(pid("a", 0), "blockquote"), text(pid("a", 1), "said so"));
  expect(collect(d).md).toBe("> said so\n");
});

const figureDoc = (props: Record<string, string>) =>
  doc(marker(pid("f", 0), "paragraph"), island(pid("f", 1), "figure", props));

test("a figure with an assets/<64 hex>.png source exports as a markdown image", () => {
  const src = `assets/${"a".repeat(64)}.png`;
  const { blocks, skips, md } = collect(figureDoc({ src, alt: "pic" }));
  expect(blocks).toEqual([{ kind: "image", src, alt: "pic" }]);
  expect(md).toBe(`![pic](${src})\n`);
  expect(skips).toEqual([]);
});

test("a figure with no src is skipped, not exported", () => {
  const { blocks, skips } = collect(figureDoc({}));
  expect(blocks.filter((b) => b.kind === "image")).toEqual([]);
  expect(skips.map((s) => s.code)).toEqual(["island-not-exportable"]);
});

// Any source with no whitespace and no parenthesis is an image both ways: written as `![alt](src)`
// and read back as the same image.
test.each(["https://example.test/x.png", "assets/abc.png", "x.pdf", "/img/a.gif"])(
  "a figure with source %j exports as a markdown image that reads back as the same image",
  (src) => {
    const { blocks, skips, md } = collect(figureDoc({ src, alt: "a" }));
    expect([blocks, md, skips]).toEqual([[{ kind: "image", src, alt: "a" }], `![a](${src})\n`, []]);
    expect(parseMarkdown(md)).toEqual([{ kind: "image", src, alt: "a" }]);
  },
);

test.each(["x y.png", "a)b", "a(b", "x)\n\n# Heading", ""])(
  "a figure whose source import cannot read back (%j) is skipped, not exported",
  (src) => {
    const { blocks, skips } = collect(figureDoc({ src, alt: "a" }));
    expect(blocks.filter((b) => b.kind === "image")).toEqual([]);
    expect(skips.map((s) => s.code)).toEqual(["island-not-exportable"]);
  },
);

// --- G-11: the export says what it could not take ---

test("G-11: an island is skipped as island-not-exportable, and the prose still exports", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "before"),
    island(pid("a", 8), "thread"),
    text(pid("a", 9), "after"),
  );
  const { skips, md } = collect(d);
  expect(skips.map((s) => s.code)).toContain("island-not-exportable");
  expect(md).toBe("beforeafter\n");
  expect(md).not.toContain("￼"); // the object char never reaches the file
});

test("G-11: a mark markdown cannot spell is skipped as no-markdown-spelling", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "annotated"));
  d = applyOp(d, addMark(d, 1, 5, "comment", pid("m", 1), "thread-handle"));
  const { skips, md } = collect(d);
  expect(skips.map((s) => s.code)).toContain("no-markdown-spelling");
  expect(skips.find((s) => s.code === "no-markdown-spelling")!.detail).toContain("comment");
  expect(md).toBe("annotated\n"); // the prose survives; only the formatting is lost
});

test("G-11: one unspellable mark reports ONCE, not once per run", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcd"));
  d = applyOp(d, addMark(d, 1, 2, "comment", pid("m", 1), "h"));
  d = applyOp(d, addMark(d, 3, 4, "comment", pid("m", 2), "h"));
  const { skips } = collect(d);
  expect(skips.filter((s) => s.code === "no-markdown-spelling")).toHaveLength(1);
});

test("the kit names no review mark: text under a suggest-insert with no writer is written, and the mark reported", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "the quick brown fox"));
  d = applyOp(d, { op: "splice", deleteIds: [], insert: { after: pid("a", 9), content: [text(pid("bot", 20), "slow ")] } });
  d = applyOp(d, addMark(d, 10, 15, "suggest-insert", pid("bot", 51), "bot.99"));
  const { md, skips } = collect(d);
  expect(md.trim()).toBe("the quickslow  brown fox");
  expect(skips).toEqual([{ code: "no-markdown-spelling", detail: "mark 'suggest-insert'" }]);
});

test("a mark writer that returns null drops the text it marks, and the drop is reported once", () => {
  const flag = defineMark("flag", { expands: true, value: "string" });
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "keep drop keep"));
  d = applyOp(d, addMark(d, 4, 9, "flag", pid("m", 1), "x"));
  const skips: Skip[] = [];
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, flag] });
  const md = toMarkdown(d, { schema, writers: [markdownWriter(flag, () => null)], onSkip: (s) => skips.push(s) });
  expect(md).toBe("keep keep\n");
  expect(skips).toEqual([{ code: "no-markdown-spelling", detail: "text marked 'flag', which its writer drops" }]);
});

test("G-11: an inline object is skipped as no-markdown-spelling", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x"), inlineObject(pid("a", 5), "widget"));
  expect(collect(d).skips.map((s) => s.code)).toContain("no-markdown-spelling");
});

test("G-11: a block type with no markdown spelling is reported, and what is inside it is still written", () => {
  const region = pid("a", 0);
  const d = doc(
    marker(region, "aside"),
    marker(pid("a", 10), "paragraph", {}, region), text(pid("a", 11), "a private remark"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "real prose"),
  );
  const { skips, md } = collect(d);
  expect(skips.map((s) => s.code)).toContain("no-markdown-spelling");
  expect(skips.find((s) => s.code === "no-markdown-spelling")!.detail).toContain("aside");

  // ITS CHILD IS STILL WRITTEN. `aside` is a type the schema does not know, so the projection
  // keeps the paragraph inside it rather than moving it to root; nothing a person wrote disappears.
  expect(md).toBe("a private remark\n\nreal prose\n");
  expect(skips).toHaveLength(1);
});

test("a doc with nothing unexportable emits NO skips — the sink is not chatty", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "just prose"));
  expect(collect(d).skips).toEqual([]);
});

test("an EMPTY paragraph is not exported — markdown has no spelling for one", () => {
  // A newly created doc can carry an empty first paragraph, and an author
  // leaves empty paragraphs behind all the time. Markdown cannot express one: blank
  // lines are separators, so `a\n\n\n\nb` parses back to exactly two paragraphs. Emitting
  // one anyway put two blank lines at the top of every exported document.
  //
  // Deliberately NOT reported through the sink: nothing is lost, and an advisory that
  // fires for every record ever initialised is noise that teaches readers to ignore it.
  const d = doc(
    marker(pid("a", 0), "paragraph"), // empty, as `init` leaves it
    marker(pid("a", 10), "heading"), text(pid("a", 11), "Title"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "Body."),
  );
  const skips: Skip[] = [];
  const blocks = fromDoc(d, (s) => skips.push(s));
  expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph"]);
  expect(skips).toEqual([]);
  expect(serialize(blocks)).toBe("# Title\n\nBody.\n"); // serialize ends with one newline, its own contract
});

test("an empty CODE block and an empty LIST ITEM are still exported — those mean something", () => {
  // The rule is about paragraphs specifically. An empty fence is a real, writable thing
  // (```\n```), and an empty bullet is a bullet the author is about to fill in.
  const fence = doc(marker(pid("a", 0), "code"));
  expect(fromDoc(fence).map((b) => b.kind)).toEqual(["code"]);

  const list = doc(
    marker(pid("b", 0), "list"),
    marker(pid("b", 1), "list-item", {}, pid("b", 0)),
  );
  const [l] = fromDoc(list);
  expect(l?.kind).toBe("list");
  expect(l?.kind === "list" && l.items.length).toBe(1);
});

test("a list's child that is not a list-item is skipped and reported, with its children", () => {
  // `aside` is a type the schema does not know, so it keeps its place under the list; it has
  // no markdown spelling there, and the paragraph inside it goes with it.
  const listId = pid("b", 0), aside = pid("b", 10);
  const d = doc(
    marker(listId, "list"),
    marker(pid("b", 1), "list-item", {}, listId), text(pid("b", 2), "item"),
    marker(aside, "aside", {}, listId), text(pid("b", 11), "**not an item**"),
    marker(pid("b", 20), "paragraph", {}, aside), text(pid("b", 21), "inside"),
  );
  const { blocks, skips, md } = collect(d);
  expect(blocks).toHaveLength(1);
  const [list] = blocks;
  expect(list?.kind === "list" && list.items.map((i) => i.inline.text)).toEqual(["item"]);
  expect(skips).toEqual([{ code: "no-markdown-spelling", detail: "block type 'aside'" }]);
  expect(md).toBe("- item\n");
});

// --- Shadow containers (containment read-repair) --------------------------------------
//
// When a list's container marker is tombstoned, the reading encloses the stranded items in
// a shadow container so the projected tree stays valid. The EXPORT has to agree with that
// reading: if the screen shows an ordered list and the markdown says six loose paragraphs,
// we have shipped two different documents and the round trip is a lie.

test("a list whose container was tombstoned still exports as an ordered list", () => {
  const listId = pid("julian", 3888);
  let d = doc(
    marker(listId, "ordered-list"),
    marker(pid("a", 1), "list-item", {}, listId), text(pid("a", 2), "first"),
    marker(pid("a", 3), "list-item", {}, listId), text(pid("a", 4), "second"),
  );
  // the `revise`-shaped damage: delete the container marker, strand its items
  d = applyOp(d, { op: "splice", deleteIds: [listId], livenessId: pid("t", 900) });

  const blocks = fromDoc(d);
  expect(blocks).toHaveLength(1);
  const list = blocks[0]!;
  expect(list.kind).toBe("list");
  // ORDERED — recovered through the tombstone, not degraded to a bullet list
  expect((list as { ordered: boolean }).ordered).toBe(true);
  expect(list.kind === "list" && list.items).toHaveLength(2);
  expect(serialize(blocks)).toBe("1. first\n2. second\n");
});

test("an orphaned list-item with no container evidence exports as a bullet list", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "loose"));
  const blocks = fromDoc(d);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.kind).toBe("list");
  expect((blocks[0] as { ordered: boolean }).ordered).toBe(false);
  expect(serialize(blocks)).toBe("- loose\n");
});
