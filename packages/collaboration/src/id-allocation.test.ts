import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serialize, materialize, offsetOf, positionIdAt } from "@zettel/model";
import type { Doc } from "@zettel/model";
import { Client } from "../src/client-core.ts";

// A text run of N characters occupies N position ids (one per character). Every builder that
// inserts text — insertText, replaceBlockText, comment replies — must therefore RESERVE N ids
// from the allocator, not 1. Reserving only 1 leaves the next allocation reusing counters that
// the run already claimed, minting DUPLICATE position ids: two runs answer to the same id, and
// the store's two offset indexes (offsetOf, positionIdAt) then disagree. That divergence made
// § 11 board-card edits splice into the wrong block ("duplicate on save"). This gate pins the
// invariant at the offset-index level, where any counter collision shows up immediately.

const seed = () => serialize(doc(
  marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "The quick brown fox"),
  marker(pid("import/md", 100), "paragraph"), text(pid("import/md", 101), "jumps over the lazy dog"),
));

// count positions whose offset does not survive a offsetOf∘positionIdAt round-trip — 0 iff the
// store holds no duplicate ids (the signature of correct per-character allocation)
const roundTripFailures = (d: Doc): number => {
  const n = materialize(d).length;
  let bad = 0;
  for (let o = 0; o < n; o++) if (offsetOf(d, positionIdAt(d, o)) !== o) bad++;
  return bad;
};

test("sequential multi-char edits never mint duplicate ids (offset indexes stay consistent)", () => {
  const c = new Client("julian", seed());
  assert.equal(roundTripFailures(c.doc), 0, "seed is consistent");

  // insertText of a multi-char string
  c.insertText(materialize(c.doc).indexOf("brown"), "very ", "test", 1_785_000_000_001);
  assert.equal(roundTripFailures(c.doc), 0, "after insertText");

  // replaceBlockText growing the block (the case that collided on the SECOND edit before the fix)
  const m1 = materialize(c.doc);
  c.replaceBlockText(m1.indexOf("jumps over the lazy dog"), "jumps over the lazy dog", "jumps over the very lazy dog", "test", 1_785_000_000_002);
  assert.equal(roundTripFailures(c.doc), 0, "after replaceBlockText #1");

  // a second multi-char replace — this is exactly what corrupted the record pre-fix
  const m2 = materialize(c.doc);
  c.replaceBlockText(m2.indexOf("The quick very brown fox"), "The quick very brown fox", "A quick sly brown fox indeed", "test", 1_785_000_000_003);
  assert.equal(roundTripFailures(c.doc), 0, "after replaceBlockText #2");

  const out = materialize(c.doc);
  assert.ok(out.includes("A quick sly brown fox indeed"), "edit landed exactly");
  assert.ok(out.includes("jumps over the very lazy dog"), "the earlier edit is intact");
});

test("a comment reply inserts a multi-char body without colliding ids", () => {
  const c = new Client("julian", seed());
  const { handle } = c.comment(4, 9, "test", 1_785_000_000_010); // "quick"
  c.replyMarkdown(handle, "this is a multi-word reply body", "test", 1_785_000_000_011);
  c.replyMarkdown(handle, "and a second reply after it", "test", 1_785_000_000_012);
  assert.equal(roundTripFailures(c.doc), 0, "replies reserve their full id span");
});
