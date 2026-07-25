import { test } from "node:test";
import assert from "node:assert/strict";
import { blockToHtml, timesFromEnvelopes } from "../src/reply-render.ts";

test("blockToHtml wraps bold/italic/code/link and escapes text", () => {
  const html = blockToHtml({ text: "a b c code x", marks: [
    { type: "bold", from: 2, to: 3 },
    { type: "code", from: 6, to: 10 },
    { type: "link", from: 11, to: 12, value: "http://e" },
  ] });
  assert.match(html, /a <strong>b<\/strong> c <code class="z-code-inline">code<\/code> /);
  assert.match(html, /<a href="http:\/\/e" rel="noopener" target="_blank">x<\/a>/);
});

test("blockToHtml escapes HTML special chars in text and link href", () => {
  const html = blockToHtml({ text: "<b> & \"q\"", marks: [] });
  assert.doesNotMatch(html, /<b>/);           // literal <b> must be escaped
  assert.match(html, /&lt;b&gt; &amp; /);
});

test("blockToHtml handles a plain block (no marks)", () => {
  assert.equal(blockToHtml({ text: "plain", marks: [] }), "plain");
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
