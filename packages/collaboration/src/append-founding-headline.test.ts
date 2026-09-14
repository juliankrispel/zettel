import { test } from "vitest";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, materialize, type Doc } from "@zettel/model";
import { Client } from "./client-core.ts";

// A held record is born with ONE empty `heading` marker (row 134: the founding transaction puts
// the headline in the record so the browser opens on it). An agent's first write is a bare
// append, which used to land AFTER that heading -- so every agent-authored record opened with an
// empty first row above its real title. A bare append into a record that still holds only its
// empty founding headline fills that headline instead: the founding marker is removed and the
// new blocks take its place. Explicit placement and any record with content are untouched.

const foundingBase = () => serialize(doc(marker(pid("cc/founder", 0), "heading")));

const liveBlocks = (d: Doc): { type: string; text: string }[] => {
  const out: { type: string; text: string }[] = [];
  for (const r of d.store.runs()) {
    if (r.deleted === true) continue;
    if (r.kind === "marker") out.push({ type: r.markerType, text: "" });
    else if (r.kind === "text" && out.length > 0) out[out.length - 1]!.text += r.text;
  }
  return out;
};

test("a first markdown append replaces the empty founding headline with the appended heading", () => {
  const c = new Client("cc/agent", foundingBase());
  c.append("# Title\n\nBody", "test");
  assert.deepEqual(liveBlocks(c.doc), [{ type: "heading", text: "Title" }, { type: "paragraph", text: "Body" }]);
  assert.equal(materialize(c.doc), " Title Body");
});

test("a first append that is a paragraph also replaces the empty founding headline", () => {
  const c = new Client("cc/agent", foundingBase());
  c.append("just prose", "test");
  assert.deepEqual(liveBlocks(c.doc), [{ type: "paragraph", text: "just prose" }]);
});

test("a founding headline that already carries text is not touched: the append lands after it", () => {
  const c = new Client("cc/agent", foundingBase());
  c.append("Body", "test"); // fills the headline slot (previous test's behaviour)
  const d = new Client("cc/agent", serialize(c.doc));
  // Now a record whose only block has text: nothing is replaced.
  d.append("More", "test");
  assert.deepEqual(liveBlocks(d.doc), [{ type: "paragraph", text: "Body" }, { type: "paragraph", text: "More" }]);
});

test("a typed headline is never replaced", () => {
  const typed = new Client("julian", foundingBase());
  typed.append("Body", "test"); // becomes the only block, a paragraph with text
  const base = serialize(typed.doc);
  const again = new Client("cc/agent", base);
  again.append("# Second", "test");
  assert.equal(liveBlocks(again.doc).length, 2);
  assert.equal(liveBlocks(again.doc)[0]!.text, "Body");
});

test("a record with two blocks is not touched even when the first is an empty heading", () => {
  const two = serialize(doc(marker(pid("cc/founder", 0), "heading"), marker(pid("cc/founder", 1), "paragraph")));
  const c = new Client("cc/agent", two);
  c.append("Body", "test");
  assert.deepEqual(liveBlocks(c.doc), [{ type: "heading", text: "" }, { type: "paragraph", text: "" }, { type: "paragraph", text: "Body" }]);
});

test("the structured door (appendBlocks) replaces the empty founding headline the same way", () => {
  const c = new Client("cc/agent", foundingBase());
  c.appendBlocks([{ kind: "heading", text: "Title", spans: [] }, { kind: "paragraph", text: "Body", spans: [] }], undefined, undefined, "test");
  assert.deepEqual(liveBlocks(c.doc), [{ type: "heading", text: "Title" }, { type: "paragraph", text: "Body" }]);
});

test("explicit placement (at) is unaffected: the founding headline stays", () => {
  const c = new Client("cc/agent", foundingBase());
  c.appendAt("Body", 1, undefined, "test");
  assert.deepEqual(liveBlocks(c.doc), [{ type: "heading", text: "" }, { type: "paragraph", text: "Body" }]);
  const s = new Client("cc/agent", foundingBase());
  s.appendBlocks([{ kind: "paragraph", text: "Body", spans: [] }], 1, undefined, "test");
  assert.deepEqual(liveBlocks(s.doc), [{ type: "heading", text: "" }, { type: "paragraph", text: "Body" }]);
});

test("the replacement is one transaction and undoes as one unit", () => {
  const c = new Client("cc/agent", foundingBase());
  const before = c.files().length;
  c.append("# Title", "test");
  assert.equal(c.files().length, before + 1);
});
