// packages/marginalia/src/reply-markdown.test.ts
import { test, expect } from "vitest";
import { replyToMarkdown } from "./reply-markdown.js";

const b = (text: string, kind = "paragraph", extra = {}) => ({ text, marks: [], kind, ...extra }) as never;

test("a list reply spells its bullets", () => {
  expect(replyToMarkdown([b("one", "list-item"), b("two", "list-item")])).toBe("- one\n- two");
});

test("an ordered list renumbers from 1", () => {
  expect(replyToMarkdown([b("a", "ordered-list-item"), b("b", "ordered-list-item")])).toBe("1. a\n2. b");
});

test("a task item spells its checkbox", () => {
  expect(replyToMarkdown([b("done", "task-list-item", { checked: true })])).toBe("- [x] done");
});

test("a blockquote spells its marker", () => {
  expect(replyToMarkdown([b("quoted", "blockquote")])).toBe("> quoted");
});

test("a fenced block spells its lang", () => {
  expect(replyToMarkdown([b("x = 1", "code", { lang: "python" })])).toBe("```python\nx = 1\n```");
});

test("paragraphs are separated by a blank line, list items are not", () => {
  expect(replyToMarkdown([b("one"), b("two")])).toBe("one\n\ntwo");
});

test("inline marks survive the round trip", () => {
  const block = { text: "make this strong", marks: [{ type: "bold", from: 5, to: 9 }], kind: "paragraph" } as never;
  expect(replyToMarkdown([block])).toBe("make **this** strong");
});

// --- LIST FAMILIES: a blank line is what keeps two lists two lists ---------------------------
//
// `- a` immediately followed by `1. b` is ONE bullet list to any markdown parser -- the `1.` is
// read as the text of a second bullet. So emitting the two tight does not merely look wrong, it
// RETYPES the ordered item on the way back in. `blocksToHtml` and `@zettel/markdown`'s own
// `serialize` both split bullet from ordered; only this emitter treated all three list kinds as
// one family. The partition now has one definition (`REPLY_LIST_FAMILY`).

test("a bullet item followed by an ordered item is separated by a blank line", () => {
  expect(replyToMarkdown([b("a", "list-item"), b("b", "ordered-list-item")])).toBe("- a\n\n1. b");
});

test("an ordered item followed by a bullet item is separated by a blank line", () => {
  expect(replyToMarkdown([b("a", "ordered-list-item"), b("b", "list-item")])).toBe("1. a\n\n- b");
});

test("a bullet item and a task item are ONE list and stay tight", () => {
  // A `<ul>` holds task items; the checkbox is a property of the item, not a second container.
  expect(replyToMarkdown([b("a", "list-item"), b("b", "task-list-item", { checked: false })]))
    .toBe("- a\n- [ ] b");
});

test("an ordered run that resumes after a bullet run renumbers from 1", () => {
  expect(replyToMarkdown([
    b("x", "ordered-list-item"), b("y", "ordered-list-item"),
    b("z", "list-item"),
    b("w", "ordered-list-item"),
  ])).toBe("1. x\n2. y\n\n- z\n\n1. w");
});
