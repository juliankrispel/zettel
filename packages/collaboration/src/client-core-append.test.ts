import { test } from "vitest";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, materialize } from "@zettel/model";
import { Client, emptyMarkdownRefusal } from "./client-core.ts";

// Task 14: Client.append(md, time?) — the append-only prose write path (M1 § G). Every test
// seeds a fresh base holding just the birth marker (one paragraph), so materialize()'s output
// is easy to reason about: one space per marker run, verbatim text otherwise (doc.ts).
const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));

test("append('hello') adds one paragraph after the birth marker", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  const file = c.append("hello", "test");
  assert.ok(file.name.startsWith("advisor/cli."));
  assert.equal(materialize(c.doc), "  hello"); // birth marker + new marker, then the text
});

test("append('# Heading\\n\\nBody') adds a heading and a paragraph, one transaction, one undo unit", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  const before = c.files().length;
  c.append("# Heading\n\nBody", "test");
  assert.equal(c.files().length, before + 1);
  const t = materialize(c.doc);
  assert.ok(t.includes("Heading"));
  assert.ok(t.includes("Body"));
});

test("append('## Sub') adds a heading-2 marker", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("## Sub", "test");
  const runs = [...c.doc.store.runs()].filter((r) => !r.deleted && r.kind === "marker");
  const types = runs.map((r) => (r as { markerType: string }).markerType);
  assert.ok(types.includes("heading-2"));
});

test("append('### Minor') adds a heading-3 marker", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("### Minor", "test");
  const runs = [...c.doc.store.runs()].filter((r) => !r.deleted && r.kind === "marker");
  const types = runs.map((r) => (r as { markerType: string }).markerType);
  assert.ok(types.includes("heading-3"));
});

// M2.5 Task 6 RE-AIMED these two. They pinned M1's boundary — code fences and lists were
// refused — and that boundary is exactly what the vocabulary slice moved. Kept rather than
// deleted, and pointed at the NEW edge: the refusal still exists, still names what it refused,
// and still leaves the record untouched. What changed is where it sits.
test("append('```\\ncode\\n```') now ACCEPTS — a fence is in the M2.5 subset", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("```\ncode\n```", "test");
  assert.equal(c.files().length, 1);
  const types = [...c.doc.store.runs()]
    .filter((r) => !r.deleted && r.kind === "marker")
    .map((r) => (r as { markerType: string }).markerType);
  assert.ok(types.includes("code"));
});

test("append('- item') now ACCEPTS — a list is in the M2.5 subset", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("- item", "test");
  const types = [...c.doc.store.runs()]
    .filter((r) => !r.deleted && r.kind === "marker")
    .map((r) => (r as { markerType: string }).markerType);
  assert.ok(types.includes("list"));
  assert.ok(types.includes("list-item"));
});

test("the refusal MOVED rather than vanished: a table is still refused, record untouched", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  assert.throws(() => c.append("| a | b |\n|---|---|\n| 1 | 2 |", "test"), /table/i);
  assert.equal(c.files().length, 0);
});

test("append with **bold** and *italic* and [link](https://x) preserves the marks", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  c.append("plain **bold** *italic* [x](https://x)", "test");
  // marks land as markOps
  assert.ok(c.doc.markOps.length > 0);
});

// ---- Rows 80/82: one empty-markdown refusal, naming the caller's verb -------------------
//
// `"zettel append: empty markdown"` was a hardcoded literal thrown from TWO layers — here in
// `appendAt` and again in `tools/zettel-cli/src/append.ts` — and both copies said "append"
// whatever door the caller actually came through. `emptyMarkdownRefusal` derives the verb from
// the door, the same way `blockedDeleteRefusal` already did. Nothing asserted this string at all
// before row 80, which is how a duplicated refusal went unnoticed.

test("the empty-markdown refusal names the verb behind the door, not a hardcoded one", () => {
  assert.equal(emptyMarkdownRefusal("append"), "zettel append: empty markdown");
  assert.equal(emptyMarkdownRefusal("revise"), "zettel revise: empty markdown");
  // A door is `verb` or `verb/variant`; only the verb reaches the reader.
  assert.equal(emptyMarkdownRefusal("append/markdown"), "zettel append: empty markdown");
  assert.equal(emptyMarkdownRefusal("revise/legacy"), "zettel revise: empty markdown");
  // The point of the row: a door that is not `append` does not say "append".
  assert.equal(emptyMarkdownRefusal("image"), "zettel image: empty markdown");
});

test("append through a non-append door refuses in that door's name", () => {
  const base = seedBase();
  const c = new Client("advisor/cli", base);
  // `appendAt` is the shared builder every prose door funnels into; `image` is a real door that
  // reaches it (tools/zettel-cli/src/image.ts -> cmdAppend -> Client.append).
  assert.throws(() => c.appendAt("   ", undefined, undefined, "image"), /^Error: zettel image: empty markdown$/);
  assert.equal(c.files().length, 0);
});
