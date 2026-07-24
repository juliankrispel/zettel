import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extract } from "../src/extract.ts";
import { renderHomepage } from "../src/render.ts";
import { normalizeHtml } from "../src/html.ts";
import { jsonToBlocks } from "../src/record.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const INDEX = join(HERE, "..", "..", "..", "site", "index.html");
const html = readFileSync(INDEX, "utf8");

test("GOLDEN GATE: renderHomepage(extract(index.html)) === index.html (normalized)", () => {
  const { record, chrome } = extract(html);
  const out = renderHomepage(record, chrome);
  const a = normalizeHtml(out), b = normalizeHtml(html);
  if (a !== b) {
    // find first divergence for a legible failure
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    assert.fail(`diverges at ${i}:\n  RENDER …${JSON.stringify(a.slice(Math.max(0, i - 70), i + 70))}\n  INDEX  …${JSON.stringify(b.slice(Math.max(0, i - 70), i + 70))}`);
  }
  assert.equal(a, b);
});

test("sub-gate: the record carries the prose as real blocks + marks", () => {
  const { record } = extract(html);
  const blocks = jsonToBlocks(record);
  assert.ok(blocks.length >= 40, `expected many content blocks, got ${blocks.length}`);
  assert.equal(blocks.filter((b) => b.role === "h2").length, 12, "12 section headings");
});

test("sub-gate: 23 gloss marks survive into the record", () => {
  const { record } = extract(html);
  const glosses = jsonToBlocks(record).flatMap((b) => b.inline.marks).filter((m) => m.type === "gloss" || m.type === "xrefgloss");
  assert.equal(glosses.length, 23);
  assert.ok(glosses.every((g) => g.value && g.value.length > 5));
});

test("sub-gate: section numbers + contents are DERIVED and match the page exactly", () => {
  const { record, chrome } = extract(html);
  const out = renderHomepage(record, chrome);
  // the derived contents block, verbatim, appears in the output
  const contents = /<div class="list">([\s\S]*?)<\/div>/.exec(out)![1]!;
  const original = /<div class="list">([\s\S]*?)<\/div>/.exec(html)![1]!;
  assert.equal(normalizeHtml(contents), normalizeHtml(original), "derived contents reproduces the original");
  // and the section headings carry derived numbers 0..11
  for (let n = 0; n <= 11; n++) assert.ok(out.includes(`<span class="hno">${n}.</span>`), `heading ${n}. present`);
});
