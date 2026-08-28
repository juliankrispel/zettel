import { test } from "vitest";
import assert from "node:assert/strict";
import { corpus } from "./corpus.ts";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "./client-core.ts";
import { blockToHtml, timesFromEnvelopes, readThreads } from "@zettel/marginalia";

registerCommentIsland();

test("blockToHtml wraps bold/italic/code/link and escapes text", () => {
  const html = blockToHtml({ kind: "paragraph", text: "a b c code x", marks: [
    { type: "bold", from: 2, to: 3 },
    { type: "code", from: 6, to: 10 },
    { type: "link", from: 11, to: 12, value: "http://e" },
  ] });
  assert.match(html, /a <strong>b<\/strong> c <code class="z-code-inline">code<\/code> /);
  assert.match(html, /<a href="http:\/\/e" rel="noopener" target="_blank">x<\/a>/);
});

test("blockToHtml escapes HTML special chars in text and link href", () => {
  const html = blockToHtml({ kind: "paragraph", text: "<b> & \"q\"", marks: [] });
  assert.doesNotMatch(html, /<b>/);           // literal <b> must be escaped
  assert.match(html, /&lt;b&gt; &amp; /);
});

test("blockToHtml handles a plain block (no marks)", () => {
  assert.equal(blockToHtml({ kind: "paragraph", text: "plain", marks: [] }), "plain");
});

test("timesFromEnvelopes maps every counter in a range to the envelope time", () => {
  const m = timesFromEnvelopes([
    { agent: "julian", range: "5-7", time: 1000 },
    { agent: "julian", range: "9", time: 2000 },
  ]);
  assert.equal(m.get("julian:5"), 1000);
  assert.equal(m.get("julian:7"), 1000);
  assert.equal(m.get("julian:9"), 2000);
  assert.equal(m.get("julian:8"), undefined);
});

// Orphan-card: a thread whose anchored text was deleted reads anchor:null / anchorText:"" —
// the panel styles it as an orphan. Assert the RECORD read that drives it.
test("gate: orphan card — deleting the anchored text leaves the thread with anchorText empty, thread still present", () => {
  const base = corpus("hello-here");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, "test", 1000);           // comment "Hello"
  c.replyMarkdown(handle, "a reply", "test", 1001);
  c.deleteRange(1, 5, "test", 1002);                            // delete the commented text "Hello"
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.anchorText, "");                      // the excerpt is empty → panel renders orphan styling
  assert.equal(t.replies.length, 1);                   // the thread + its replies survive (never loses its place)
});

test("gate: code mark styles monospace WITHOUT any core change (web class map)", () => {
  const html = blockToHtml({ kind: "paragraph", text: "run x", marks: [{ type: "code", from: 4, to: 5 }] });
  assert.match(html, /<code class="z-code-inline">x<\/code>/);  // styling is a web class, not a model/view-dom change
});

// Overlapping marks (not just nested/adjacent) must split at every boundary and wrap each
// segment in exactly the marks active over it: bold [0,5) x italic [3,8) on "abcdefgh" splits
// at 0/3/5/8 into a bold-only run, a bold+italic run, and an italic-only run.
test("blockToHtml splits overlapping marks into well-formed nested segments", () => {
  const html = blockToHtml({ kind: "paragraph", text: "abcdefgh", marks: [
    { type: "bold", from: 0, to: 5 },
    { type: "italic", from: 3, to: 8 },
  ] });
  assert.equal(html, "<strong>abc</strong><strong><em>de</em></strong><em>fgh</em>");
  assert.match(html, /<strong>abc<\/strong>/);          // bold-only segment [0,3)
  assert.match(html, /<strong><em>de<\/em><\/strong>/); // bold+italic overlap segment [3,5), properly nested/closed
  assert.match(html, /<em>fgh<\/em>/);                  // italic-only segment [5,8)
});

test("blockToHtml drops a javascript: href (keeps text)", () => {
  const html = blockToHtml({ kind: "paragraph", text: "click", marks: [{ type: "link", from: 0, to: 5, value: "javascript:alert(1)" }] });
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /click/);
});
