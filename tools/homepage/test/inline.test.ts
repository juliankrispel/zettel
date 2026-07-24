import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractInline, renderInline } from "../src/inline.ts";
import { normalizeHtml } from "../src/html.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, "..", "..", "..", "site", "index.html"), "utf8");

// Pull every <p> inner-HTML out of the page (paragraphs are single-line in the source) and
// prove the inline core round-trips each byte-for-byte under the golden normalizer. This is
// the hardest part of the projection — glosses, cites, xrefs, em, links, footnote refs.
const paras = [...html.matchAll(/<p(?: [^>]*)?>(.*?)<\/p>/g)].map((m) => m[1]!);

test("every paragraph's inline HTML survives extract -> render (golden-equal)", () => {
  assert.ok(paras.length >= 20, `expected many paragraphs, got ${paras.length}`);
  const failures: string[] = [];
  for (const inner of paras) {
    const round = renderInline(extractInline(inner));
    if (normalizeHtml(round) !== normalizeHtml(inner)) failures.push(inner);
  }
  assert.deepEqual(failures, [], `${failures.length} paragraph(s) failed to round-trip; first:\n${failures[0]}`);
});

test("gloss slip text is recovered decoded, and there are 23 across the page", () => {
  const allMarks = paras.flatMap((p) => extractInline(p).marks);
  const glosses = allMarks.filter((m) => m.type === "gloss" || m.type === "xrefgloss");
  // the abstract lives in the header, not a bare <p> matched above; count data-g directly too
  const dataG = (html.match(/data-g="/g) ?? []).length;
  assert.equal(dataG, 23, "23 glosses on the page");
  assert.ok(glosses.every((g) => g.value && g.value.length > 0), "every gloss carries its slip text");
  assert.ok(glosses.every((g) => !g.value!.includes("&#") && !g.value!.includes("&amp;")), "slip text is entity-decoded");
});

test("cites carry their ref id; a known xref+gloss is one mark, not two", () => {
  const marks = paras.flatMap((p) => extractInline(p).marks);
  assert.ok(marks.some((m) => m.type === "cite" && m.value === "ref1"), "a cite to ref1");
  assert.ok(marks.some((m) => m.type === "xrefgloss"), "the xref+gloss compound is a single mark");
});
