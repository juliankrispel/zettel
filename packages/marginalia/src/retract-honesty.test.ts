import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, attributesAt, addMark, retireMark, tx, anchorAt,
  serialize, deserialize, spliceAt, positionCount, serializePositionId, type Doc, type MarkOp, type MarkChange,
} from "@zettel/model";
import { registerCommentIsland, commentThreadIsland } from "@zettel/island-comment";
import { registerGlossIsland, glossIsland } from "@zettel/island-gloss";
import { buildComment, buildRetractThread, readThreads, readGlosses, COMMENT_MARK, MARGINALIA } from "./index.js";

// ADR 019's named gate: "a retract by an agent that sorts BELOW the author now removes the
// anchor mark in attributesAt's reading, with no island-tombstone rescue required."
//
// The tombstone rescue is why this defect could hide. buildRetractThread does two things in one
// transaction — tombstone the island AND remove the anchor mark — and the rendering paths all
// key off the island, so a lost mark-remove was invisible: readThreads dropped the thread
// anyway. The mark itself stayed live in attributesAt, which is the reading a DECORATION or any
// mark-driven consumer sees. So this test asserts on attributesAt directly; that is the only
// place the difference shows.

beforeAll(() => {
  registerCommentIsland();
  registerGlossIsland();
});

// "aaa/retractor" < "zzz/author" under pidCompare (agent name first), so the retractor CANNOT
// outrank the author. Before ADR 019 this is exactly the case buildRetractThread's own comment
// admitted it lost. A same-agent fixture — which is what marginalia.test.ts uses — passes
// either way and would prove nothing here.
const AUTHOR = "zzz/author";
const RETRACTOR = "aaa/retractor";

const seed = () => {
  const authorAlloc = createAllocator(AUTHOR, 0);
  const ids = authorAlloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, AUTHOR, authorAlloc, 1, 6); // over "hello"
  return { doc: apply(base, txn), handle, retractorAlloc: createAllocator(RETRACTOR, 0) };
};

// A PLACED thread, hand-built the way `buildComment` used to file one (marginalia region +
// island spliced at doc end, then the anchor mark) -- needed ONLY by the re-anchoring test
// below, which forces a `serialize`/`deserialize` round trip to exercise the SAME canonical
// pidCompare ordering every render path applies. `doc.unplaced` is not yet part of the wire
// form (Task 8's job), so an UNPLACED thread cannot survive that round trip today; this fixture
// sidesteps that gap rather than muddy the mark-ordering property under test with it.
const seedPlaced = () => {
  const authorAlloc = createAllocator(AUTHOR, 0);
  const ids = authorAlloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const threadId = authorAlloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const withIsland = apply(base, tx(
    { origin: "comment", agent: AUTHOR },
    spliceAt(base, positionCount(base), 0, [marker(authorAlloc.alloc(1)[0]!, MARGINALIA), commentThreadIsland(threadId, doc())]),
  ));
  const anchor: MarkChange = {
    op: "mark",
    markOp: { id: authorAlloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add", start: anchorAt(withIsland, 1, "before"), end: anchorAt(withIsland, 6, "after"), value: handle },
  };
  return { doc: apply(withIsland, tx({ origin: "comment", agent: AUTHOR }, anchor)), handle };
};

test("fixture: the retractor really does sort below the author, and the anchor is live", () => {
  expect(RETRACTOR < AUTHOR).toBe(true);
  const { doc: d, handle } = seed();
  expect(attributesAt(d, 1)[COMMENT_MARK], "precondition: the anchor mark is live").toBe(handle);
});

test("a retractor that sorts below the author still removes the anchor from attributesAt", () => {
  const { doc: d, handle, retractorAlloc } = seed();
  const after = apply(d, buildRetractThread(d, RETRACTOR, retractorAlloc, handle));
  expect(attributesAt(after, 1)[COMMENT_MARK]).toBeUndefined();
});

test("the user-visible reading agrees (the tombstone also hides it — see the re-anchor test)", () => {
  const { doc: d, handle, retractorAlloc } = seed();
  const after = apply(d, buildRetractThread(d, RETRACTOR, retractorAlloc, handle));
  expect(readThreads(after).some((t) => t.handle === handle)).toBe(false);
  // showDeleted still surfaces it, attributed to the retractor — retraction is append-only,
  // so the thread is hidden, never erased.
  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === handle);
  expect(shown?.deleted).toBe(true);
  expect(shown?.deletedBy).toBe(RETRACTOR);
});

// The pin above does NOT exercise readThreads' own retirement guard: for the PLACED arm,
// buildRetractThread tombstones the island too, and readThreads drops a tombstoned island
// before it ever consults markByHandle (measured — deleting the guard left all three tests
// above green, back when they too were placed fixtures; today's three above use `seed()`,
// which files UNPLACED, and its retract arm never tombstones anything at all — retirement is
// by name, not position, spec §1.3). The guard's real failure class is RE-ANCHORING: retire a
// thread's anchor mark and append a new one carrying the SAME handle over a different range,
// with no tombstone anywhere. Both ops then key markByHandle by the same handle, and without
// the guard the winner is whichever lands last in doc.markOps — which, after serialize's
// pidCompare canonicalization, is the higher-sorting AGENT. That is the identical defect shape
// as the gloss migration, in the comment reader. This test forces that canonicalization via a
// real `serialize`/`deserialize` round trip, so it needs `seedPlaced()` (above) rather than
// `seed()` — `doc.unplaced` does not survive that round trip yet (Task 8).
const REANCHOR = "aaa/reanchor"; // sorts BELOW zzz/author, so array order alone would lose

test("re-anchoring: readThreads follows the live anchor, not the retired one", () => {
  const { doc: d, handle } = seedPlaced();
  const alloc = createAllocator(REANCHOR, 0);
  const original = d.markOps.find((op): op is MarkOp =>
    op.type === COMMENT_MARK && op.action === "add" && String(op.value) === handle)!;
  expect(original, "fixture: the original anchor add exists").toBeTruthy();

  // Retire the anchor over "hello" and re-anchor the SAME handle over "world" (offsets 7..12).
  const moved = apply(d, tx(
    { origin: "reanchor", agent: REANCHOR },
    retireMark(original, alloc.alloc(1)[0]!),
    addMark(d, 7, 12, COMMENT_MARK, alloc.alloc(1)[0]!, handle),
  ));
  // Round-trip to force the canonical pidCompare order every render path applies — this is what
  // turns "last in array order" into "highest-sorting agent".
  const canonical: Doc = deserialize(serialize(moved));

  const thread = readThreads(canonical).find((t) => t.handle === handle);
  expect(thread, "the thread is still live — nothing was tombstoned").toBeTruthy();
  expect(thread!.anchorText).toBe("world");
});

// readGlosses carries the identical markByHandle lookup, so it carries the identical failure
// class. Pinned separately rather than assumed: the two readers are copies, and a copy is
// exactly the kind of thing that gets fixed in one place only.
test("re-anchoring: readGlosses follows the live anchor, not the retired one", () => {
  const authorAlloc = createAllocator(AUTHOR, 0);
  const ids = authorAlloc.alloc(12);
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));

  const gid = authorAlloc.alloc(1)[0]!;
  const glossHandle = serializePositionId(gid);
  const gbody = doc(marker(authorAlloc.alloc(1)[0]!, "paragraph"), text(authorAlloc.alloc(4)[0]!, "note"));
  const seeded = apply(base, tx(
    { origin: "gloss", agent: AUTHOR },
    spliceAt(base, positionCount(base), 0, [glossIsland(gid, gbody, "gloss")]),
    addMark(base, 1, 6, "gloss", authorAlloc.alloc(1)[0]!, glossHandle), // over "hello"
  ));
  expect(readGlosses(seeded)[0]!.anchorText, "fixture: the gloss starts on 'hello'").toBe("hello");

  const alloc = createAllocator(REANCHOR, 0);
  const original = seeded.markOps.find((op): op is MarkOp =>
    op.type === "gloss" && op.action === "add" && String(op.value) === glossHandle)!;
  const moved = apply(seeded, tx(
    { origin: "reanchor", agent: REANCHOR },
    retireMark(original, alloc.alloc(1)[0]!),
    addMark(seeded, 7, 12, "gloss", alloc.alloc(1)[0]!, glossHandle), // over "world"
  ));
  const canonical: Doc = deserialize(serialize(moved));

  const gloss = readGlosses(canonical).find((g) => g.handle === glossHandle);
  expect(gloss, "the gloss is still live — nothing was tombstoned").toBeTruthy();
  expect(gloss!.anchorText).toBe("world");
});
