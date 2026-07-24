import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { deserialize } from "@zettel/model";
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
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    assert.fail(`diverges at ${i}:\n  RENDER …${JSON.stringify(a.slice(Math.max(0, i - 70), i + 70))}\n  INDEX  …${JSON.stringify(b.slice(Math.max(0, i - 70), i + 70))}`);
  }
  assert.equal(a, b);
});

test("addressable:false is byte-identical to the default (publish path untouched)", () => {
  const { record, chrome } = extract(html);
  const dflt = renderHomepage(record, chrome);
  assert.equal(renderHomepage(record, chrome, { addressable: false }), dflt);
  assert.equal(normalizeHtml(dflt), normalizeHtml(html), "default output still matches the page");
  assert.ok(!dflt.includes("data-pos="), "no addressability attributes leak into the default/publish output");
});

test("addressable:true wraps every content block in a data-pos span carrying its handle", () => {
  const { record, chrome } = extract(html);
  const addr = renderHomepage(record, chrome, { addressable: true });
  const addressable = jsonToBlocks(record).filter((b) => typeof b.attrs["holeKey"] === "number" || b.role === "board-card");
  assert.equal((addr.match(/data-pos="/g) ?? []).length, addressable.length, "one data-pos per content block (holes + board cards)");
  const handles = [...addr.matchAll(/data-pos="([^"]*)"/g)].map((m) => m[1]!);
  assert.ok(handles.every((h) => /^[0-9]/.test(h)), "every data-pos is a serialized position id (ADR 014)");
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

test("sub-gate: 23 gloss ISLANDS live in the record (2 xrefgloss, non-empty body slots)", () => {
  const { record } = extract(html);
  const runs = [...deserialize(record).store.runs()];
  const islands = runs.filter((r) => r.kind === "island" && r.islandType === "gloss");
  assert.equal(islands.length, 23, "23 gloss islands underlie the 23 gloss marks");
  const xref = islands.filter((r) => (r as any).props.variant === "xrefgloss");
  assert.equal(xref.length, 2, "2 islands carry the xrefgloss variant");
  assert.equal(islands.length - xref.length, 21, "the remaining 21 carry the plain gloss variant");
  for (const isl of islands) {
    const body = (isl as any).slots?.["body"];
    assert.ok(body, "every gloss island has a body slot");
    let text = "";
    for (const br of body.store.runs()) if (br.kind === "text" && !br.deleted) text += br.text;
    assert.ok(text.length > 0, "every gloss island's body slot carries non-empty slip text");
  }
});

test("sub-gate: section numbers + contents are DERIVED and match the page exactly", () => {
  const { record, chrome } = extract(html);
  const out = renderHomepage(record, chrome);
  const contents = /<div class="list">([\s\S]*?)<\/div>/.exec(out)![1]!;
  const original = /<div class="list">([\s\S]*?)<\/div>/.exec(html)![1]!;
  assert.equal(normalizeHtml(contents), normalizeHtml(original), "derived contents reproduces the original");
  for (let n = 0; n <= 11; n++) assert.ok(out.includes(`<span class="hno">${n}.</span>`), `heading ${n}. present`);
});
