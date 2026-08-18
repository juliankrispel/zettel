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
// THE DISTINCTION IS MECHANISM-DERIVABLE, from the materialized doc and nothing else. A retract
// splices exactly one position -- the island -- and touches no prose (see buildRetractThread). A
// sweep is a text delete, so the SAME livenessId also tombstones body text runs. That is the
// whole test, and it needs no provenance, no txn log, and no trust in a `meta.origin` field.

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

test("a prose delete that also covers the island is reported as a removal, not a retraction", () => {
  const { doc: d, alloc } = seed();
  const t = only(sweepFromProse(d, alloc));
  expect(t.deleted).toBe(true);
  expect(t.deletedBy).toBe(AUTHOR);
  // The honest label: it went with the text around it. Nobody withdrew this conversation.
  expect(t.removedWithText).toBe(true);
});

test("the two are told apart by what ELSE the splice removed, not by who ran it", () => {
  // Same agent, same record, same `deletedBy`. If the reading keyed on the actor -- which is all
  // `livenessId` carries -- these two would be indistinguishable, which is exactly the defect.
  const a = seed();
  const retracted = only(apply(a.doc, buildRetractThread(a.doc, AUTHOR, a.alloc, a.handle)));
  const b = seed();
  const swept = only(sweepFromProse(b.doc, b.alloc));

  expect(retracted.deletedBy).toBe(swept.deletedBy);      // same actor
  expect(retracted.deleted).toBe(swept.deleted);          // same tombstone
  expect(retracted.removedWithText).toBe(false);          // different ACT
  expect(swept.removedWithText).toBe(true);
});
