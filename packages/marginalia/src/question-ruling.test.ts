import {
  apply, arrayStore, attributesAt, createAllocator, marker, text, tx, spliceAt, isDeleted, offsetOf,
  resolveAmongSiblings,
  type Doc, type PositionId,
} from "@zettel/model";
import { questionMarkOps, buildQuestionRuling } from "./comments.js";
import { mentionedSeats, readThreads } from "./index.js";
import { positionCount } from "@zettel/model";
import { expect, test } from "vitest";

// One paragraph at offset 0 (its marker), text "opt" at 1..4.
const seed = (agent: string): { doc: Doc; markerId: PositionId } => {
  const alloc = createAllocator(agent);
  const markerId = alloc.alloc(1)[0]!;
  const doc: Doc = { store: arrayStore([marker(markerId, "list-item"), text(alloc.alloc(3)[0]!, "opt")]), markOps: [], unplaced: new Map() };
  return { doc, markerId };
};

test("with no incumbent claim, it is a bare add — one op, no retirement", () => {
  const { doc, markerId } = seed("aaa");
  const alloc = createAllocator("aaa");
  const ops = questionMarkOps(doc, alloc, { markerOffset: 0, markerId }, "status", "decided");
  expect(ops).toHaveLength(1);
  const after = apply(doc, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(after, 0)["status"]).toBe("decided");
});

// THE ROW 47 GATE, at builder granularity. `aaa` sorts BELOW `zzz`, so a bare add could never win.
test("a lower-sorting seat that rules LAST is the seat the reading shows", () => {
  const { doc, markerId } = seed("aaa");
  const high = createAllocator("zzz");
  const first = apply(doc, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(doc, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(first, 0)["chosen"]).toBe(true);

  const low = createAllocator("aaa");
  const ops = questionMarkOps(first, low, { markerOffset: 0, markerId }, "chosen", false);
  expect(ops.length).toBeGreaterThan(1); // a retirement, then the add
  const second = apply(first, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(second, 0)["chosen"]).toBe(false);
});

// A THIRD act after `zzz` wins is load-bearing: `aaa` then `zzz` (low-then-high) is winnable
// by a bare add on `pidCompare` alone and proves nothing about retirement (that was the
// decorative half — a review caught it). Only `zzz` then `aaa` (high-then-low) requires the
// retire branch, since a bare add from the lower-sorting seat can never outrank a live
// higher-sorting incumbent. This test now exercises both directions.
test("marks keep changing hands in both directions, including the retirement-requiring one", () => {
  const { doc, markerId } = seed("aaa");
  const low = createAllocator("aaa");
  const a = apply(doc, tx({ origin: "mark", agent: "aaa" },
    ...questionMarkOps(doc, low, { markerOffset: 0, markerId }, "chosen", false)));
  const high = createAllocator("zzz");
  const b = apply(a, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(a, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(b, 0)["chosen"]).toBe(true);

  // `aaa` rules again, displacing `zzz`'s now-incumbent claim — unreachable without retirement.
  const ops = questionMarkOps(b, low, { markerOffset: 0, markerId }, "chosen", false);
  expect(ops.length).toBeGreaterThan(1); // a retirement, then the add
  const c = apply(b, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(c, 0)["chosen"]).toBe(false);
});

// A question block and one option block, both with text. Returns the SAME allocator used to
// mint the seed's own ids — a fresh `createAllocator("julian")` per test would start back at
// counter 0 and collide with ids the seed already minted for that agent (marginalia.test.ts's
// own `seed()` returns `alloc` for exactly this reason: one allocator per agent per continuity,
// never two independent instances racing over the same counter space).
const seedQuestion = (agent: string) => {
  const alloc = createAllocator(agent);
  const qId = alloc.alloc(1)[0]!;
  const qText = alloc.alloc(3)[0]!;
  const oId = alloc.alloc(1)[0]!;
  const oText = alloc.alloc(3)[0]!;
  const doc: Doc = {
    store: arrayStore([marker(qId, "paragraph"), text(qText, "ask"), marker(oId, "list-item"), text(oText, "yes")]),
    markOps: [],
    unplaced: new Map(),
  };
  return { doc, alloc, question: { markerOffset: 0, markerId: qId }, option: { markerOffset: 4, markerId: oId } };
};

test("one transaction carries the ruling, the decision, the thread and the reply", () => {
  const s = seedQuestion("julian");
  const { txn, thread } = buildQuestionRuling(s.doc, "julian", s.alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  const after = apply(s.doc, txn);

  expect(attributesAt(after, s.option.markerOffset)["chosen"]).toBe(true);
  expect(attributesAt(after, s.question.markerOffset)["status"]).toBe("decided");
  const threads = readThreads(after);
  expect(threads.map((t) => t.handle)).toContain(thread);

  // LOAD-BEARING: a thread with replies: [] would satisfy the assertions above. The reply's
  // op-order composition — buildReplyRich against postComment, not doc — is the entire novelty
  // of this builder, so the applied doc must show ONE reply carrying the structural mention.
  const found = threads.find((t) => t.handle === thread)!;
  expect(found.replies).toHaveLength(1);
  expect(found.replies[0]!.blocks[0]!.objects?.[0]?.seat).toBe("cc/asker");
});

// THE DOORBELL, from the envelope alone — this is what `decideWake` will see.
test("the transaction mentions the asker's seat", () => {
  const s = seedQuestion("julian");
  const { txn } = buildQuestionRuling(s.doc, "julian", s.alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  expect(mentionedSeats({ ops: txn.ops })).toContain("cc/asker");
});

// A question posed WITHOUT status=open still decides. The bare-add path, end to end.
test("a question with no status mark at all rules to decided", () => {
  const s = seedQuestion("julian");
  const { txn } = buildQuestionRuling(s.doc, "julian", s.alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  expect(attributesAt(apply(s.doc, txn), s.question.markerOffset)["status"]).toBe("decided");
});

// ABSENCE REFUSES; IT NEVER SUBSTITUTES.
test("a tap on a removed option refuses and mints nothing", () => {
  const s = seedQuestion("julian");
  const alloc = s.alloc;
  // Remove the option block's marker, so its id is TOMBSTONED (not "never seen").
  const removed = apply(s.doc, tx({ origin: "delete", agent: "julian" },
    spliceAt(s.doc, s.option.markerOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!)));
  // Prove the fixture before the property: the guard under test is isDeleted, so the id must be
  // deleted AND still resolvable — which is exactly what makes offsetOf===null the wrong guard.
  expect(isDeleted(removed, s.option.markerId)).toBe(true);
  expect(offsetOf(removed, s.option.markerId)).not.toBeNull();
  const before = positionCount(removed);
  expect(() => buildQuestionRuling(removed, "julian", alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  })).toThrow(/removed|not live/i);
  expect(positionCount(removed)).toBe(before);
});

// A LIVE MULTI-SEAT RECORD MAKES A CACHED OFFSET STALE. Once isDeleted proves the id, the id's
// CURRENT offsetOf is authoritative — the caller's markerOffset is not. A peer inserting a block
// above the question is exactly this: the recorded offsets in `s.question`/`s.option` go stale,
// but the ids still identify the SAME two blocks, wherever they now sit.
test("a stale caller offset does not redirect the ruling onto the wrong block", () => {
  const s = seedQuestion("julian");

  // A peer inserts a new paragraph ABOVE the question — two fresh positions land at 0 and 1,
  // pushing the question and option two positions further down. `s.question.markerOffset` (0)
  // and `s.option.markerOffset` (4) are now stale: offset 0 is the NEW block, not the question.
  const inserted = apply(s.doc, tx({ origin: "insert", agent: "julian" },
    spliceAt(s.doc, 0, 0, [marker(s.alloc.alloc(1)[0]!, "paragraph"), text(s.alloc.alloc(1)[0]!, "z")])));

  const { txn, thread } = buildQuestionRuling(inserted, "julian", s.alloc, {
    question: s.question, option: s.option, asker: "cc/asker", optionText: "yes",
  });
  const after = apply(inserted, txn);

  // Lands on the blocks the IDS still identify — their current offsetOf in `inserted` — not on
  // whatever the stale recorded offsets now happen to point at.
  const qOffset = offsetOf(inserted, s.question.markerId)!;
  const oOffset = offsetOf(inserted, s.option.markerId)!;
  expect(attributesAt(after, qOffset)["status"]).toBe("decided");
  expect(attributesAt(after, oOffset)["chosen"]).toBe(true);

  // And NOT on the new block sitting at the stale offset the caller cached.
  expect(attributesAt(after, s.question.markerOffset)["status"]).not.toBe("decided");

  const found = readThreads(after).find((t) => t.handle === thread)!;
  expect(found.anchor).not.toBeNull();
  expect(found.anchor!.from).toBe(qOffset);
});

// ---- fix round 1, Finding 1: the single-winner rule ---------------------------------------
//
// A question with a REAL nested option list -- `seedQuestion` above (one paragraph "question",
// one bare option, no structural nesting between them) cannot exercise this: `project()` never
// resolves the option as the question's CHILD there, so `siblingOptionOffsets` finds nothing
// and `chosenMarkOps` degrades to the pre-fix single-target behavior. This fixture builds the
// two-hop shape for real: question list-item -> nested list -> two option list-items.
const seedQuestionWithTwoOptions = (agent: string) => {
  const alloc = createAllocator(agent);
  const qId = alloc.alloc(1)[0]!;
  const qText = alloc.alloc(3)[0]!; // "ask"
  const listId = alloc.alloc(1)[0]!;
  const oIdA = alloc.alloc(1)[0]!;
  const oTextA = alloc.alloc(3)[0]!; // "yes"
  const oIdB = alloc.alloc(1)[0]!;
  const oTextB = alloc.alloc(2)[0]!; // "no"
  const doc: Doc = {
    store: arrayStore([
      marker(qId, "list-item"), text(qText, "ask"),
      marker(listId, "list", {}, qId),
      marker(oIdA, "list-item", {}, listId), text(oTextA, "yes"),
      marker(oIdB, "list-item", {}, listId), text(oTextB, "no"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  return {
    doc, alloc,
    question: { markerOffset: offsetOf(doc, qId)!, markerId: qId },
    optionA: { markerOffset: offsetOf(doc, oIdA)!, markerId: oIdA },
    optionB: { markerOffset: offsetOf(doc, oIdB)!, markerId: oIdB },
  };
};

// TWO WINNERS is the record-level defect fix round 1 found: `questionMarkOps` retired only
// incumbents covering the TAPPED offset, so a `chosen` claim on a SIBLING option (a different
// offset) was invisible to that scan. Rule option A, then option B: exactly one option may
// carry `chosen` afterward, and it must be the one just ruled -- never both.
test("ruling a DIFFERENT option retires the first choice: exactly one winner, always the latest", () => {
  const s = seedQuestionWithTwoOptions("julian");

  const first = buildQuestionRuling(s.doc, "julian", s.alloc, {
    question: s.question, option: s.optionA, asker: "cc/asker", optionText: "yes",
  });
  const afterFirst = apply(s.doc, first.txn);
  expect(attributesAt(afterFirst, s.optionA.markerOffset)["chosen"], "fixture: the first ruling actually chose A").toBe(true);

  const second = buildQuestionRuling(afterFirst, "julian", s.alloc, {
    question: s.question, option: s.optionB, asker: "cc/asker", optionText: "no",
  });
  const afterSecond = apply(afterFirst, second.txn);

  // EXACTLY ONE WINNER -- both checked directly, since this fixture has only two options.
  expect(attributesAt(afterSecond, s.optionA.markerOffset)["chosen"], "A must be retired, not still chosen").not.toBe(true);
  expect(attributesAt(afterSecond, s.optionB.markerOffset)["chosen"], "B must be the current winner").toBe(true);

  // The question still reads decided (status is single-target already, unaffected by this fix).
  expect(attributesAt(afterSecond, s.question.markerOffset)["status"]).toBe("decided");

  // Two rulings mint two threads -- ordinary, expected, and NOT what this test is about; named
  // here only so a reader doesn't mistake "two threads" itself for the defect.
  const threads = readThreads(afterSecond);
  expect(threads.map((t) => t.handle)).toEqual(expect.arrayContaining([first.thread, second.thread]));
});

// ---- fix round 1's amendment: the CONCURRENT half, which no write-time change can close ----
//
// Two seats on two REPLICAS tap different options against the SAME base doc. Each
// `buildQuestionRuling` retires every incumbent it CAN see -- which is none, since neither
// replica has integrated the other's transaction yet -- and adds its own live `chosen` claim.
// A union merge legitimately delivers BOTH, live, at different offsets: this is not a defect
// in the builder, it is the definition of the situation (docs/superpowers/specs/
// 2026-08-15-question-cards-design.md, "Singular is a property of the READING").
//
// This is the gate that CANNOT be produced by clicking: a UI-driven test only ever applies one
// ruling after the other has already been integrated (the sequential case, proven above).
// Only constructing both transactions against the SAME unintegrated base, then merging,
// exercises the merge at all.
test("CONCURRENT: two ruling transactions built against the SAME base, merged in BOTH orders, resolve to the SAME single winner", () => {
  const s = seedQuestionWithTwoOptions("julian");

  // Two REPLICAS: "aaa" builds a ruling for option A, "zzz" builds one for option B, BOTH
  // against `s.doc` -- neither has integrated the other's transaction. Each retires only what
  // it can see (nothing), exactly like the row 47 gate this slice's write-time fix already
  // covers -- the fixture proves that below.
  const rulingA = buildQuestionRuling(s.doc, "aaa", createAllocator("aaa"), {
    question: s.question, option: s.optionA, asker: "cc/asker", optionText: "yes",
  });
  const rulingB = buildQuestionRuling(s.doc, "zzz", createAllocator("zzz"), {
    question: s.question, option: s.optionB, asker: "cc/asker", optionText: "no",
  });

  const orderAB = apply(apply(s.doc, rulingA.txn), rulingB.txn);
  const orderBA = apply(apply(s.doc, rulingB.txn), rulingA.txn);

  // FIXTURE CHECK: this really is the concurrent case, not an accidental sequential one --
  // BOTH claims are live in EITHER merge order (neither transaction retired the other, because
  // neither could see it).
  expect(attributesAt(orderAB, s.optionA.markerOffset)["chosen"], "fixture: A's claim survives the merge").toBe(true);
  expect(attributesAt(orderAB, s.optionB.markerOffset)["chosen"], "fixture: B's claim survives the merge").toBe(true);

  const candidates = [s.optionA, s.optionB];
  const resolvedAB = resolveAmongSiblings(orderAB, "chosen", candidates);
  const resolvedBA = resolveAmongSiblings(orderBA, "chosen", candidates);

  // THE GATE: order-independent, and both surfaces (view-dom's card, the CLI's `--marks`) read
  // this SAME fold -- see packages/view-dom/src/question-card.test.ts and
  // tools/zettel-cli/test/block-marks-effective.test.ts for the per-surface proof.
  expect(resolvedAB, "the resolution must not depend on which order the merge applied the two transactions").toEqual(resolvedBA);
  expect(resolvedAB?.contested, "the record legitimately holds two live winners at once -- not a corruption").toBe(true);
  // "zzz" sorts ABOVE "aaa" by pidCompare (agent name first), so B (zzz's ruling) must win, in
  // EITHER merge order.
  expect(resolvedAB?.winner).toEqual(s.optionB.markerId);
});
