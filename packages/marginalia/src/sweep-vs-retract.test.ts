import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, spliceAt, tx, positionCount, type Doc, type Allocator,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildRetractThread, readThreads } from "./index.js";

// FIX 3 (2026-08-18): STOP MINTING A SPEECH ACT FROM AN ACCIDENT.
//
// `retract` is a verb somebody SPEAKS. They name a thread and withdraw it, and the reading is
// right to say who did it. A sweep is an accident: a prose delete whose range happened to cover
// an invisible comment region, tombstoning the island as collateral. The record distinguishes
// these perfectly -- it always did -- but the reading did not. It derived its label from
// `livenessId` alone, which answers "whose splice removed this run" and cannot answer "was
// removing it the point".
//
// So five threads in weird-machines-thesis.zettel came out as "[retracted by julian]" over an
// edit in which Julian never used the word. The record was honest throughout this incident; the
// reading was the only thing that lied.
//
// THE DISTINCTION WAS MECHANISM-DERIVABLE, from the materialized doc and nothing else. A retract
// spliced exactly one position -- the island -- and touched no prose (see buildRetractThread). A
// sweep was a text delete, so the SAME livenessId also tombstoned body text runs.
//
// TASK 7 (spec unplaced-islands, 2026-08-19): the whole SWEEP HALF of that distinction is now
// unconstructible for a freshly-filed thread, not merely correctly labelled. `buildComment`
// stopped placing the island in the store at all (spec §4) -- it lives in `doc.unplaced`, which
// holds no position, so no splice's `deleteIds` can ever name it (this is the writer-side G4
// this file's own fixtures now prove; the reader-side frozen-fixture version is
// unplaced-threads.test.ts's G4). "a prose delete that also covers the island is reported as a
// removal" below is REWRITTEN, not deleted: the claim it makes is now false (there is nothing
// left to cover), and a stale assertion of the old shape would be exactly the kind of drift this
// file exists to catch in OTHER code.

beforeAll(() => { registerCommentIsland(); });

const AUTHOR = "julian";

// A record with prose and one filed thread, anchored over "hello".
const seed = () => {
  const alloc = createAllocator(AUTHOR, 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, AUTHOR, alloc, 1, 6);
  return { doc: apply(base, txn), handle, alloc };
};

const only = (d: Doc) => {
  const threads = readThreads(d, { showDeleted: true });
  expect(threads.length).toBe(1);
  return threads[0]!;
};

test("fixture: the thread is live, undeleted, and reports no removal", () => {
  const { doc: d } = seed();
  const t = only(d);
  expect(t.deleted).toBe(false);
  expect(t.removedWithText).toBe(false);
});

test("a spoken retraction is reported as a retraction", () => {
  const { doc: d, handle, alloc } = seed();
  const after = apply(d, buildRetractThread(d, AUTHOR, alloc, handle));
  const t = only(after);
  expect(t.deleted).toBe(true);
  expect(t.deletedBy).toBe(AUTHOR);
  // Nothing else went with it, so nothing dilutes the claim: somebody said retract.
  expect(t.removedWithText).toBe(false);
});

// The incident's shape: ONE editor splice running from inside the prose to the document end,
// covering body text AND the hidden comment region that sits behind it.
const sweepFromProse = (d: Doc, alloc: Allocator): Doc => apply(d, tx(
  { origin: "user", agent: AUTHOR },
  spliceAt(d, 3, positionCount(d) - 3, undefined, undefined, undefined, alloc.alloc(1)[0]!),
));

test("a prose delete that used to reach the island now cannot -- an unplaced thread survives a whole-body sweep untouched", () => {
  const { doc: d, alloc } = seed();
  const t = only(sweepFromProse(d, alloc));
  // No position, no splice target: the incident's shape is unconstructible for a thread
  // `buildComment` filed today, not merely mislabelled if it happened.
  expect(t.deleted).toBe(false);
  expect(t.removedWithText).toBe(false);
});

test("retract and a covering prose sweep are no longer confusable: only retract marks the thread deleted", () => {
  // Same agent, same record. Before this slice these two were told apart ONLY by
  // `removedWithText` (both tombstoned the island; the speech act vs. the accident was the only
  // difference visible in the reading). Now the accident cannot happen at all: the sweep leaves
  // the thread live, and only the spoken retraction ever marks it deleted.
  const a = seed();
  const retracted = only(apply(a.doc, buildRetractThread(a.doc, AUTHOR, a.alloc, a.handle)));
  const b = seed();
  const swept = only(sweepFromProse(b.doc, b.alloc));

  expect(retracted.deleted).toBe(true);
  expect(retracted.deletedBy).toBe(AUTHOR);
  expect(swept.deleted, "the sweep can no longer reach an unplaced thread").toBe(false);
  expect(retracted.removedWithText).toBe(false);
  expect(swept.removedWithText).toBe(false);
});
