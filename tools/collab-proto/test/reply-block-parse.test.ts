import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000);
  return { c, handle };
};

// G-1 + G-3: the defect measured on 2026-08-07, asserted AT THE RECORD.
test("G-1/G-3: a two-item bullet list reaches the record as two list items", () => {
  const { c, handle } = seed();
  c.reply(handle, "- one\n- two", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(blocks.map((b) => b.text), ["one", "two"]);
});

test("blockquote and code reach the record as themselves", () => {
  const { c, handle } = seed();
  c.reply(handle, "> quoted\n\n```\nx = 1\n```", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["blockquote", "code"]);
});

// G-4: whole-write refusal. A "did it throw" assertion would pass a per-block drop; this cannot.
//
// fix-round-1 (2026-08-07): `assert.throws(...)` used to run FIRST and short-circuit the test on
// failure, so the `files().length` assertion below it was never reached under a mutation class
// where the reply throws only AFTER minting (e.g. validation moved to run post-`this.commit(...)`)
// -- that mutation makes `assert.throws` PASS (it did throw) while a txn was still filed, and the
// old test structure could never see that, because node's `assert.throws` never returns control to
// the line after it on failure OR on success in a way that composes with a second independent
// check being reachable regardless. Restructured with try/catch so BOTH properties -- it threw,
// AND nothing was written -- are asserted unconditionally on every run; neither can mask the other.
test("G-4: a heading refuses the WHOLE write, and the record is unwritten", () => {
  const { c, handle } = seed();
  const before = c.files().length;
  let threw = false;
  try {
    c.reply(handle, "ok para\n\n# a heading\n\nalso ok", 1001);
  } catch {
    threw = true;
  }
  assert.equal(threw, true, "the reply call threw");
  assert.equal(c.files().length, before, "no txn was filed");
  // seed() opens the thread via `c.comment()`, which writes no reply of its own (the anchor's
  // commented prose lives in `anchorText`, not `replies`) -- so a correctly whole-write-refused
  // reply leaves `replies` at its true pre-write count, 0, not 1. (The brief's own literal test
  // asserted 1 here; verified against `emptyBody()`/`bodyDocOf` in comments.ts and a direct
  // readThreads() probe -- a fresh thread has zero replies until a reply lands. See task-3-report.)
  assert.equal(readThreads(c.doc).find((t) => t.handle === handle)!.replies.length, 0,
    "no reply was appended -- not one accepted block was kept");
});

// G-5: the message names the offender and the accepted set.
test("G-5: the refusal names the offending block and the accepted set", () => {
  const { c, handle } = seed();
  try {
    c.reply(handle, "# a heading", 1001);
    assert.fail("expected a refusal");
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, /heading/, "names the offending block");
    assert.match(m, /list-item/, "names the accepted set");
  }
});

// G-6: nesting refuses rather than flattening (R-3).
test("G-6: a nested list refuses rather than being silently unindented", () => {
  const { c, handle } = seed();
  assert.throws(() => c.reply(handle, "- one\n  - nested", 1001), /nest|flat/i);
});

// G-8: marks still round-trip through the new parser.
test("G-8: inline marks survive the block parser", () => {
  const { c, handle } = seed();
  c.reply(handle, "plain **bold** here", 1001);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  assert.equal(block.text, "plain bold here");
  assert.ok(block.marks.some((m) => m.type === "bold"));
});
