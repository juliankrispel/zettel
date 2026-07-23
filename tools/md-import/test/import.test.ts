import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { importMarkdown } from "../src/import.ts";
import { parseInline, parseMarkdown } from "../src/markdown.ts";
import { canonicalJson } from "../src/canonical-json.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(HERE, "fixtures", name), "utf8");
const A = "import/md";

// ---- exact structure on a tiny input --------------------------------------

test("headings + paragraph + a bold span produce the exact runs and mark op", () => {
  const doc = JSON.parse(importMarkdown("# Hi\n\nhello **world**"));
  assert.equal(doc.v, 1);
  assert.deepEqual(doc.runs, [
    { kind: "marker", id: { agent: A, counter: 0 }, markerType: "heading", attrs: { level: 1 } },
    { kind: "text", startId: { agent: A, counter: 1 }, text: "Hi", attrs: {} },
    { kind: "marker", id: { agent: A, counter: 3 }, markerType: "paragraph", attrs: {} },
    { kind: "text", startId: { agent: A, counter: 4 }, text: "hello world", attrs: {} },
  ]);
  // "world" is global offsets [10,15); bold is expanding: start binds AFTER offset 9,
  // end binds BEFORE the doc end.
  assert.deepEqual(doc.markOps, [
    {
      id: { agent: A, counter: 15 },
      type: "bold",
      action: "add",
      start: { ref: { agent: A, counter: 9 }, bias: "after" },
      end: { ref: "doc-end", bias: "before" },
    },
  ]);
});

test("counter space is shared: mark-op ids continue after every position id", () => {
  const doc = JSON.parse(importMarkdown("**x**"));
  // marker(0) + text "x"(1) => next free counter is 2, taken by the bold mark op
  assert.equal(doc.markOps[0].id.counter, 2);
});

// ---- golden file ----------------------------------------------------------

test("rich.md imports byte-for-byte to the golden canonical JSON", () => {
  assert.equal(importMarkdown(fixture("rich.md")), fixture("rich.json"));
});

test("rich.md: nested list is parented under its enclosing list-item; link carries its href", () => {
  const doc = JSON.parse(importMarkdown(fixture("rich.md")));
  const markers = doc.runs.filter((r: { kind: string }) => r.kind === "marker");
  const lists = markers.filter((m: { markerType: string }) => m.markerType === "list");
  assert.equal(lists.length, 2, "outer list + one nested list");
  const items = markers.filter((m: { markerType: string }) => m.markerType === "list-item");
  // the nested list's parent is a list-item id (of the enclosing item)
  const itemIds = new Set(items.map((i: { id: { counter: number } }) => i.id.counter));
  assert.ok(itemIds.has(lists[1].parent.counter), "nested list parented to a list-item");
  const code = markers.find((m: { markerType: string }) => m.markerType === "code");
  assert.deepEqual(code.attrs, { lang: "ts" });
  const link = doc.markOps.find((o: { type: string }) => o.type === "link");
  assert.equal(link.value, "https://zettel.test/x");
});

// ---- canonical-format guarantees ------------------------------------------

test("output is a canonical fixpoint of the stringifier (ADR 015)", () => {
  for (const name of ["rich.md", "first-principles.md"]) {
    const out = importMarkdown(fixture(name));
    assert.equal(canonicalJson(JSON.parse(out)), out, `${name} must be canonical`);
  }
});

test("import is deterministic", () => {
  const src = fixture("first-principles.md");
  assert.equal(importMarkdown(src), importMarkdown(src));
});

test("markOps are sorted by id (agent then counter)", () => {
  const doc = JSON.parse(importMarkdown(fixture("first-principles.md")));
  for (let i = 1; i < doc.markOps.length; i++) {
    const a = doc.markOps[i - 1].id, b = doc.markOps[i].id;
    assert.ok(a.agent < b.agent || (a.agent === b.agent && a.counter < b.counter), "ascending id order");
  }
});

test("empty input yields an empty canonical body", () => {
  assert.equal(importMarkdown(""), '{"markOps":[],"runs":[],"v":1}');
});

test("--agent id flows into every minted id", () => {
  const doc = JSON.parse(importMarkdown("# H", "julian"));
  assert.equal(doc.runs[0].id.agent, "julian");
});

test("an empty agent id is rejected (no silent fallback)", () => {
  assert.throws(() => importMarkdown("# H", ""), /agent id must be non-empty/);
});

// ---- corpus smoke ---------------------------------------------------------

test("the real first-principles.md corpus imports to a valid v1 body without throwing", () => {
  const doc = JSON.parse(importMarkdown(fixture("first-principles.md")));
  assert.equal(doc.v, 1);
  assert.ok(doc.runs.length > 50);
  assert.ok(doc.runs.every((r: { kind: string }) => ["text", "marker", "island", "inline-object"].includes(r.kind)));
  // headings and lists both survived the round through the parser
  const types = new Set(doc.runs.filter((r: { kind: string }) => r.kind === "marker").map((m: { markerType: string }) => m.markerType));
  assert.ok(types.has("heading"));
  assert.ok(types.has("list-item"));
});

// ---- inline parser --------------------------------------------------------

test("parseInline: bold, italic, bold-italic, link, and inline code", () => {
  assert.deepEqual(parseInline("**b**"), { text: "b", spans: [{ type: "bold", from: 0, to: 1 }] });
  assert.deepEqual(parseInline("*i*"), { text: "i", spans: [{ type: "italic", from: 0, to: 1 }] });
  assert.deepEqual(parseInline("***x***"), {
    text: "x",
    spans: [{ type: "bold", from: 0, to: 1 }, { type: "italic", from: 0, to: 1 }],
  });
  assert.deepEqual(parseInline("`c`"), { text: "c", spans: [{ type: "code", from: 0, to: 1 }] });
  assert.deepEqual(parseInline("[t](u)"), { text: "t", spans: [{ type: "link", from: 0, to: 1, value: "u" }] });
});

test("parseInline: intra-word underscores are NOT emphasis (identifier safety)", () => {
  assert.deepEqual(parseInline("a_b_c"), { text: "a_b_c", spans: [] });
});

test("parseInline: an unterminated delimiter is treated as a literal", () => {
  assert.deepEqual(parseInline("a * b"), { text: "a * b", spans: [] });
  assert.deepEqual(parseInline("`unclosed"), { text: "`unclosed", spans: [] });
});

test("parseMarkdown: a fenced code block is captured verbatim with its language", () => {
  const [block] = parseMarkdown("```js\nlet a = 1;\nlet b = 2;\n```");
  assert.deepEqual(block, { kind: "code", lang: "js", text: "let a = 1;\nlet b = 2;" });
});

// ---- canonical-json rejections (ADR 015 rules 4 & 5) ----------------------

test("canonicalJson rejects NaN/Infinity and non-plain values", () => {
  assert.throws(() => canonicalJson({ x: NaN }), /non-finite/);
  assert.throws(() => canonicalJson({ x: Infinity }), /non-finite/);
  assert.throws(() => canonicalJson({ x: undefined }), /undefined/);
  assert.throws(() => canonicalJson({ x: new Date() }), /non-plain/);
});
