import { test } from "vitest";
import assert from "node:assert/strict";
import { corpus } from "./corpus.ts";
import type { Doc } from "@zettel/model";
import { Client } from "./client-core.ts";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";

registerCommentIsland();

const seededDir = () => {
  const base = corpus("hello-paragraph");
  return new Client("julian", base, []);
};

// Derive a real in-block range from the doc rather than hardcoding offsets: the seed's
// first run is always the paragraph marker (position 0), so the block's text starts at
// position 1 — take its first 5 characters ("Hello").
const firstWordRange = (doc: Doc, len: number): { from: number; to: number } => {
  for (const r of doc.store.runs()) {
    if (r.kind === "marker") return { from: 1, to: 1 + len };
  }
  throw new Error("test: no block marker found in seeded doc");
};

test("Client.react on the opening comment surfaces a chip via readThreads", () => {
  const c = seededDir();
  // comment the first block, then react to the opening comment (target = thread handle)
  const range = firstWordRange(c.doc, 5); // "Hello"
  const { handle } = c.comment(range.from, range.to, "test", 1000);
  c.react(handle, handle, "👍", true, "test", 1001);
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.reactions.length, 1);
  assert.equal(t.reactions[0]!.emoji, "👍");
  assert.equal(t.reactions[0]!.count, 1);
});

test("react --off toggles the chip away", () => {
  const c = seededDir();
  const range = firstWordRange(c.doc, 5);
  const { handle } = c.comment(range.from, range.to, "test", 1000);
  c.react(handle, handle, "👍", true, "test", 1001);
  c.react(handle, handle, "👍", false, "test", 1002);
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.reactions.length, 0);
});
// Regression (Task 7b, now covered by the range-token allocator): a react's opId lives in island
// PROPS, not in runs/markOps. A fresh Client (a new CLI process, reloaded only from the emitted txn
// files) derives its next counter from those files' RANGE TOKENS — which already declare the react's
// consumed counter — so its next react cannot re-mint the SAME range and collide on the append-only
// txn filename. (This is exactly what a doc walk got wrong; the allocator no longer walks the doc.)
test("a fresh Client after a react does not collide on the next react (next counter from range tokens)", () => {
  const base = corpus("hello-paragraph");
  const c1 = new Client("julian", base, []);
  const range = firstWordRange(c1.doc, 5); // "Hello"
  const { file: commentFile, handle } = c1.comment(range.from, range.to, "test", 1000);
  const reactFile = c1.react(handle, handle, "👍", true, "test", 1001);
  // a NEW process: reload only from the emitted txn files
  const c2 = new Client("julian", base, [commentFile, reactFile]);
  const reactFile2 = c2.react(handle, handle, "👍", false, "test", 1002);
  assert.notEqual(reactFile2.name, reactFile.name); // no filename collision → counter advanced past the react opId
});
