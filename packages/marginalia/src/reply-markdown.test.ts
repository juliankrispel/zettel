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
