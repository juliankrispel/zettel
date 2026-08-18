import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, materialize, offsetOf, positionCount, type Doc } from "@zettel/model";
import { buildComment } from "@zettel/marginalia";
import { Client } from "../src/client-core.ts";

// FIX 1 (2026-08-18). A bare append lands at the END OF THE BODY, not at the end of the
// DOCUMENT -- because those stopped being the same place the moment anyone filed a comment.
//
// `buildComment` appends the comment region (a `marginalia` marker plus one opaque
// `comment-thread` island per thread) at `positionCount(doc)`. So did every append door. The
// second one to run therefore put prose BEHIND the region, stranding it in the middle of the
// body while it stayed invisible on screen (`showBlock: isBodyBlock`) -- and from that moment
// any selection crossing the seam swept the threads. That is not a hypothetical ordering: it is
// what happened to weird-machines-thesis.zettel, where two `origin: "append"` transactions
// landed after four threads and five conversations later reported themselves retracted.
//
// view-dom's carve (hidden-span.ts) is the permanent guard and protects records already in that
// state. THIS is the other half: stop putting new records into it. Both are permanent -- the
// carve because island-shaped records exist forever, this because an append landing behind the
// comment region is wrong on its own terms, whether or not anything later deletes across it.

const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));

// The offset of the record's `marginalia` marker, or null when it has no comment region.
const marginaliaAt = (d: Doc): number | null => {
  for (const r of d.store.runs()) {
    if (r.kind === "marker" && r.deleted !== true && r.markerType === "marginalia") return offsetOf(d, r.id);
  }
  return null;
};

// Everything after the marginalia marker belongs to the comment region. It must be the tail of
// the document, always: that is the invariant the whole design silently assumed and never
// enforced.
const regionIsLast = (d: Doc): boolean => {
  const at = marginaliaAt(d);
  if (at === null) throw new Error("fixture has no comment region");
  for (const r of d.store.runs()) {
    if (r.kind !== "marker" || r.deleted === true || r.markerType === "marginalia") continue;
    const off = offsetOf(d, r.id);
    if (off !== null && off > at) return false; // a body block sits BEHIND the region
  }
  return true;
};

// A client whose record already carries one comment thread, filed the ordinary way.
const withComment = (): Client => {
  const c = new Client("julian", seedBase());
  c.commit((d, alloc) => ({ txn: buildComment(d, "julian", alloc, 0, 1).txn, extra: null }), "test");
  assert.notEqual(marginaliaAt(c.doc), null, "fixture should have a comment region");
  return c;
};

test("a bare append after a comment exists keeps the comment region last", () => {
  const c = withComment();
  c.append("a paragraph written after the comment", "test");
  assert.ok(regionIsLast(c.doc), "append put prose behind the comment region");
});

test("the appended prose is still really in the document, and reads in order", () => {
  // Guarding the placement is worthless if it costs the write. The text must be present, and it
  // must read BEFORE the region's object-replacement character, not after it.
  const c = withComment();
  c.append("second thought", "test");
  const text = materialize(c.doc);
  assert.ok(text.includes("second thought"), "the appended text is missing");
  assert.ok(text.indexOf("second thought") < text.indexOf("￼"), "prose landed after the region");
});

test("repeated appends stay in document order behind each other, and all before the region", () => {
  const c = withComment();
  c.append("first", "test");
  c.append("second", "test");
  c.append("third", "test");
  const text = materialize(c.doc);
  assert.ok(regionIsLast(c.doc));
  assert.ok(text.indexOf("first") < text.indexOf("second"), "appends lost their order");
  assert.ok(text.indexOf("second") < text.indexOf("third"), "appends lost their order");
});

test("the structured blocks door places by the same rule", () => {
  const c = withComment();
  c.appendBlocks([{ kind: "paragraph", text: "via the structured door", spans: [] }], undefined, undefined, "test");
  assert.ok(regionIsLast(c.doc), "appendBlocks put prose behind the comment region");
});

test("an image lands before the region too", () => {
  const c = withComment();
  c.appendImage(`assets/${"a".repeat(64)}.png`, "a cat", "test");
  assert.ok(regionIsLast(c.doc), "appendImage put a figure behind the comment region");
});

test("a NEW comment still files itself at the very end, after the prose", () => {
  // The region belongs at the tail; only BODY writes are held in front of it. A comment filed
  // after this fix must still be able to reach the end, or the second thread would land in the
  // body -- the same defect wearing the other hat.
  const c = withComment();
  c.append("more prose", "test");
  c.commit((d, alloc) => ({ txn: buildComment(d, "julian", alloc, 0, 1).txn, extra: null }), "test");
  const islands = [...c.doc.store.runs()].filter((r) => r.kind === "island" && r.deleted !== true);
  assert.equal(islands.length, 2, "expected two comment-thread islands");
  assert.ok(regionIsLast(c.doc), "the second comment did not land in the region");
});

test("with no comment region, a bare append still lands at the document end", () => {
  // The un-commented record is the overwhelmingly common case and must be byte-for-byte what it
  // always was: `positionCount(doc)`, no lookup, no behaviour change.
  const c = new Client("julian", seedBase());
  const before = positionCount(c.doc);
  c.append("plain", "test");
  assert.equal(materialize(c.doc), "  plain");
  assert.ok(positionCount(c.doc) > before);
});
