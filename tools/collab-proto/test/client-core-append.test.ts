import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, materialize } from "@zettel/model";
import { Client } from "../src/client-core.ts";

// Task 14: Client.append(md, time?) — the append-only prose write path (M1 § G). Every test
// seeds a fresh base holding just the birth marker (one paragraph), so materialize()'s output
// is easy to reason about: one space per marker run, verbatim text otherwise (doc.ts).
const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));

test("append('hello') adds one paragraph after the birth marker", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  const file = c.append("hello");
  assert.ok(file.name.startsWith("advisor/cli."));
  assert.equal(materialize(c.doc), "  hello"); // birth marker + new marker, then the text
});

test("append('# Heading\\n\\nBody') adds a heading and a paragraph, one transaction, one undo unit", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  const before = c.files().length;
  c.append("# Heading\n\nBody");
  assert.equal(c.files().length, before + 1);
  const t = materialize(c.doc);
  assert.ok(t.includes("Heading"));
  assert.ok(t.includes("Body"));
});

test("append('## Sub') adds a heading-2 marker", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("## Sub");
  const runs = [...c.doc.store.runs()].filter((r) => !r.deleted && r.kind === "marker");
  const types = runs.map((r) => (r as { markerType: string }).markerType);
  assert.ok(types.includes("heading-2"));
});

test("append('```\\ncode\\n```') THROWS -- code blocks unsupported in M1", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  assert.throws(() => c.append("```\ncode\n```"), /unsupported/i);
  // record untouched
  assert.equal(c.files().length, 0);
});

test("append('- item') THROWS -- lists unsupported in M1", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  assert.throws(() => c.append("- item"), /unsupported/i);
});

test("append with **bold** and *italic* and [link](https://x) preserves the marks", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("plain **bold** *italic* [x](https://x)");
  // marks land as markOps
  assert.ok(c.doc.markOps.length > 0);
});
