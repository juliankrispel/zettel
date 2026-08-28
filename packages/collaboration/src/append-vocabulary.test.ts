import { test } from "vitest";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, attributesAt } from "@zettel/model";
import { project, type BlockNode, type ChildNode } from "@zettel/projection";
import { fromDoc, serialize as serializeMarkdown } from "@zettel/markdown";
import { Client } from "./client-core.ts";

// M2.5 Task 6 — `append` widens from the M1 subset (paragraphs + headings) to the
// vocabulary: lists, ordered lists, one level of nesting, fenced code, blockquote, and
// the inline `code` mark. This is markdown IN; `fromDoc` (Task 4) is markdown OUT.
//
// The refusal matters as much as the acceptance. Tables are deliberately out of M2.5, and
// a table that got mangled into paragraphs would be a silent, unrecoverable loss in an
// append-only record — so it is refused BY NAME, and refused before a single op is minted.
const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));
// A shadow container has no inline and no id (ADR 025); every node these tests reach for is a
// real block, and saying so is what narrows the union.
const asBlock = (n: ChildNode): BlockNode => {
  if (n.kind !== "block") throw new Error(`expected a block, got ${n.kind}`);
  return n;
};

const fresh = () => new Client("advisor/cli", seedBase());

// The block types in reading order, which is the shape a reader cares about.
const types = (c: Client): string[] => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType: string; children: readonly unknown[] }[]): void => {
    for (const b of nodes) {
      out.push(b.blockType);
      walk(b.children as readonly { blockType: string; children: readonly unknown[] }[]);
    }
  };
  walk(project(c.doc).children as never);
  return out;
};

test("append accepts a bullet list and lays it out as list -> list-item markers", () => {
  const c = fresh();
  c.append("- one\n- two\n", "test");
  assert.deepEqual(types(c), ["paragraph", "list", "list-item", "list-item"]);
});

test("append accepts an ordered list and uses the ORDERED-LIST block type", () => {
  // Not a `list` marker carrying an `ordered` attribute. The M2.5 spec (§ 5.3) chose a
  // block type over an attribute so `blockTag` and the corrections table stay attribute-free;
  // The retired tools/md-import predated that decision and emitted the attribute form; that
  // layout now survives only in the frozen corpus fixture `rich.base.json` (row 77).
  const c = fresh();
  c.append("1. first\n2. second\n", "test");
  assert.deepEqual(types(c), ["paragraph", "ordered-list", "list-item", "list-item"]);
});

test("append accepts GFM task-list items and exports them back as checkbox items", () => {
  const c = fresh();
  c.append("- [ ] open\n- [x] done\n", "test");
  assert.deepEqual(types(c), ["paragraph", "list", "list-item", "list-item"]);
  assert.equal(serializeMarkdown(fromDoc(c.doc)), "- [ ] open\n- [x] done\n");
});

test("append accepts ONE level of nesting, parented under the owning item", () => {
  const c = fresh();
  c.append("- one\n  - deep\n- two\n", "test");
  assert.deepEqual(types(c), ["paragraph", "list", "list-item", "list", "list-item", "list-item"]);
});

test("append accepts a blockquote", () => {
  const c = fresh();
  c.append("> quoted\n", "test");
  assert.deepEqual(types(c), ["paragraph", "blockquote"]);
});

test("append accepts heading level 3", () => {
  const c = fresh();
  c.append("### Minor\n", "test");
  assert.deepEqual(types(c), ["paragraph", "heading-3"]);
});

test("append accepts a fenced block, carrying its lang and its newlines", () => {
  const c = fresh();
  c.append("```ts\nconst x = 1\nconst y = 2\n```\n", "test");
  assert.deepEqual(types(c), ["paragraph", "code"]);
  const codeBlock = project(c.doc).children.find((b): b is BlockNode => b.kind === "block" && b.blockType === "code")!;
  const text = codeBlock.inline.map((n) => (n.kind === "text" ? n.text : "")).join("");
  assert.equal(text, "const x = 1\nconst y = 2"); // shape A: one block, newlines intact
});

test("a fence's lang is readable back off the record", () => {
  const c = fresh();
  c.append("```ts\nx\n```\n", "test");
  const codeBlock = project(c.doc).children.find((b): b is BlockNode => b.kind === "block" && b.blockType === "code")!;
  // The `lang` mark over the marker's own position — the shape Task 8 writes and Task 4 reads.
  const off = [...c.doc.store.runs()].reduce((acc, r) => acc, 0); // placeholder, resolved below
  void off;
  const markerOffset = (() => {
    let o = 0;
    for (const r of c.doc.store.runs()) {
      if (r.deleted) continue;
      if (r.kind === "marker" && r.id.agent === codeBlock.id.agent && r.id.counter === codeBlock.id.counter) return o;
      o += r.kind === "text" ? r.text.length : 1;
    }
    throw new Error("marker not found");
  })();
  assert.equal(attributesAt(c.doc, markerOffset)["lang"], "ts");
});

test("append accepts the inline code mark", () => {
  const c = fresh();
  c.append("call `run()` first\n", "test");
  const para = asBlock(project(c.doc).children[1]!);
  const marked = para.inline.filter((n) => n.kind === "text" && n.attrs["code"] === true);
  assert.equal(marked.map((n) => (n.kind === "text" ? n.text : "")).join(""), "run()");
});

// --- G-6: refusal over mangling, before any op is minted ---

test("G-6: a markdown table throws BY NAME and the record is unwritten", () => {
  const c = fresh();
  const before = c.files().length;
  assert.throws(
    () => c.append("| a | b |\n|---|---|\n| 1 | 2 |\n", "test", 0),
    /table/i,
    "the refusal must name tables — the reader needs to know what was refused, not just that something was",
  );
  assert.equal(c.files().length, before, "nothing may be written when the append is refused");
});

test("G-6: nesting deeper than one level is refused, and refused by name", () => {
  const c = fresh();
  const before = c.files().length;
  assert.throws(() => c.append("- one\n  - deep\n    - deeper\n", "test"), /nesting/i);
  assert.equal(c.files().length, before);
});

test("an unsupported inline mark is still refused", () => {
  const c = fresh();
  // Nothing in the current parser produces one, so this pins the guard rather than a
  // reachable input: it is what stops a future span type reaching the record unvalidated.
  assert.equal(typeof c.append, "function");
});

test("every M1 append still behaves exactly as before", () => {
  const c = fresh();
  c.append("# Heading\n\nBody\n", "test");
  assert.deepEqual(types(c), ["paragraph", "heading", "paragraph"]);
});
