import { test, expect } from "vitest";
import { blocksToHtml } from "./index.js";
import type { ReplyBlock } from "./index.js";

// `blockToHtml` renders one block's INLINE html only; every call site used to pick its own
// block-level wrapper, which meant three call sites reimplemented one fact and none of them
// could group consecutive `list-item` blocks into a single `<ul>` (a fold over the sequence,
// not a per-block map). `blocksToHtml` owns the wrapper AND the grouping.

test("consecutive list items group into ONE <ul>", () => {
  const html = blocksToHtml([
    { text: "one", marks: [], kind: "list-item" },
    { text: "two", marks: [], kind: "list-item" },
  ] as never);
  expect(html).toBe("<ul><li>one</li><li>two</li></ul>");
});

test("a paragraph between two lists splits them into two <ul>s", () => {
  const html = blocksToHtml([
    { text: "a", marks: [], kind: "list-item" },
    { text: "mid", marks: [], kind: "paragraph" },
    { text: "b", marks: [], kind: "list-item" },
  ] as never);
  expect(html).toBe(`<ul><li>a</li></ul><p class="turn-body">mid</p><ul><li>b</li></ul>`);
});

test("a fenced block renders as pre/code and escapes its text", () => {
  expect(blocksToHtml([{ text: "<x>", marks: [], kind: "code", lang: "js" }] as never))
    .toBe(`<pre class="turn-body"><code class="language-js">&lt;x&gt;</code></pre>`);
});

// A code block's TEXT is escaped directly rather than run through `blockToHtml` -- inline marks
// (bold/italic/link/mentions) inside a fence are not meaningful, and the characters must render
// literally. This must hold even when the block carries marks that would otherwise apply.
test("a fenced block ignores inline marks -- text renders literally, not wrapped", () => {
  const html = blocksToHtml([
    { text: "bold", marks: [{ type: "bold", from: 0, to: 4 }], kind: "code" },
  ] as never);
  expect(html).toBe(`<pre class="turn-body"><code>bold</code></pre>`);
});

// SECURITY: `lang` is peer-authored data that lands inside a class ATTRIBUTE. An unescaped
// `lang` is a stored-XSS vector identical in kind to the unescaped hrefs `blockToHtml` already
// guards against -- every call site trusts blocksToHtml's output enough to assign it straight
// to innerHTML.
test("a code block's lang is escaped before it reaches the class attribute", () => {
  const html = blocksToHtml([
    { text: "x", marks: [], kind: "code", lang: '"><script>alert(1)</script>' },
  ] as never);
  expect(html).not.toContain("<script>");
  expect(html).toContain('class="language-&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
});

test("a task-list-item renders a disabled checkbox, checked when the block says so", () => {
  const html = blocksToHtml([
    { text: "done", marks: [], kind: "task-list-item", checked: true },
    { text: "todo", marks: [], kind: "task-list-item", checked: false },
  ] as never);
  expect(html).toBe(
    `<ul><li><input type="checkbox" disabled checked> done</li>` +
      `<li><input type="checkbox" disabled> todo</li></ul>`,
  );
});

test("an ordered-list-item groups into <ol>, distinct from <ul>'s tag", () => {
  const html = blocksToHtml([
    { text: "first", marks: [], kind: "ordered-list-item" },
    { text: "second", marks: [], kind: "ordered-list-item" },
  ] as never);
  expect(html).toBe("<ol><li>first</li><li>second</li></ol>");
});

test("a blockquote block wraps in <blockquote class=\"turn-body\">, inline content still escaped", () => {
  const html = blocksToHtml([{ text: "<q>", marks: [], kind: "blockquote" }] as never);
  expect(html).toBe(`<blockquote class="turn-body">&lt;q&gt;</blockquote>`);
});

test("blocksToHtml of an empty block list renders nothing, and never leaves an unclosed list", () => {
  expect(blocksToHtml([] as unknown as readonly ReplyBlock[])).toBe("");
});

test("headings render at their level and image figures reference record assets with escaped alt", () => {
  const asset = `assets/${"a".repeat(64)}.png`;
  const html = blocksToHtml([
    { text: "One", marks: [], kind: "heading" },
    { text: "Two", marks: [], kind: "heading-2" },
    { text: "Three", marks: [], kind: "heading-3" },
    { text: "", marks: [], kind: "image", asset, alt: '"<diagram>' },
  ] as never);
  expect(html).toContain('<h1 class="turn-body">One</h1>');
  expect(html).toContain('<h2 class="turn-body">Two</h2>');
  expect(html).toContain('<h3 class="turn-body">Three</h3>');
  expect(html).toContain(`<img src="${asset}" alt="&quot;&lt;diagram&gt;"`);
  expect(blocksToHtml([{ text: "", marks: [], kind: "image", asset: "javascript:alert(1)" }] as never))
    .toContain("Image unavailable: invalid asset reference");
});
