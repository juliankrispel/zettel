import { test } from "node:test";
import assert from "node:assert/strict";
import { addMark, apply, doc, marker, offsetOf, pid, text, tx } from "@zettel/model";
import { blockMarks } from "../src/block-marks.ts";
import { bodyReadings } from "../src/reading.ts";

// FIX ROUND 1's AMENDMENT: "Singular is a property of the READING, not of the record"
// (docs/superpowers/specs/2026-08-15-question-cards-design.md). Two live `chosen` claims on
// DIFFERENT sibling options, minted by DIFFERENT agents, NEITHER retiring the other -- exactly
// what a union merge of two concurrent rulings legitimately produces (see
// packages/marginalia/src/question-ruling.test.ts's own "CONCURRENT" test, which proves
// `buildQuestionRuling` really produces this shape when neither writer can see the other's
// transaction). `zettel read --block <handle> --marks` must resolve the SAME single winner the
// card does (packages/view-dom/src/question-card.test.ts's own "CONCURRENT" tests) -- gate 6,
// card/CLI parity.
//
// Ruled shape: outer list > question list-item > nested list > two option list-items.
const concurrentDoc = () => {
  let d = doc(
    marker(pid("s", 0), "list"),
    marker(pid("julian", 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid("julian", 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
    marker(pid("s", 40), "list-item", {}, pid("s", 30)),
    text(pid("s", 41), "Wait a week"),
  );
  const qOff = offsetOf(d, pid("julian", 1))!;
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question")));
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "status", pid("mark", 1), "decided")));

  const option1Off = offsetOf(d, pid("s", 31))!;
  const option2Off = offsetOf(d, pid("s", 40))!;
  // TWO LIVE `chosen` claims, on DIFFERENT sibling options, from DIFFERENT agents, in SEPARATE
  // transactions, NEITHER retiring the other -- the concurrent case itself.
  d = apply(d, tx({ agent: "aaa", origin: "test" }, addMark(d, option1Off, option1Off + 1, "chosen", pid("aaa", 0), true)));
  d = apply(d, tx({ agent: "zzz", origin: "test" }, addMark(d, option2Off, option2Off + 1, "chosen", pid("zzz", 0), true)));
  return { doc: d, option1: pid("s", 31), option2: pid("s", 40) };
};

const rowFor = (d: ReturnType<typeof concurrentDoc>["doc"], markerId: ReturnType<typeof concurrentDoc>["option1"]) => {
  const row = bodyReadings(d).find((r) => r.markerId.agent === markerId.agent && r.markerId.counter === markerId.counter);
  assert.ok(row !== undefined, "fixture: the option must be readable");
  return row!;
};

test("CONCURRENT: both options still carry a live `chosen` claim -- the record keeps both", () => {
  const { doc: d, option1, option2 } = concurrentDoc();
  const reading1 = blockMarks(d, rowFor(d, option1));
  const reading2 = blockMarks(d, rowFor(d, option2));
  assert.equal(reading1.state.filter((m) => m.type === "chosen").length, 1, "option1's own claim is still there");
  assert.equal(reading2.state.filter((m) => m.type === "chosen").length, 1, "option2's own claim is still there");
});

test("CONCURRENT: exactly ONE option's chosen claim reads effective -- the pidCompare-max across siblings", () => {
  const { doc: d, option1, option2 } = concurrentDoc();
  const reading1 = blockMarks(d, rowFor(d, option1));
  const reading2 = blockMarks(d, rowFor(d, option2));
  const chosen1 = reading1.state.find((m) => m.type === "chosen")!;
  const chosen2 = reading2.state.find((m) => m.type === "chosen")!;

  // "zzz" sorts ABOVE "aaa" by pidCompare (agent name first) -- option2 (zzz's claim) must be
  // the one effective claim; option1's own claim must read SHADOWED, even though nothing on
  // option1's OWN marker competes with it locally.
  assert.equal(chosen1.effective, false, "option1 lost the cross-sibling contest -- must read shadowed");
  assert.equal(chosen2.effective, true, "option2 (zzz's claim) is the resolved winner");

  // Never both, never neither.
  assert.notEqual(chosen1.effective, chosen2.effective);
});

// PARITY WITH THE CARD: `packages/view-dom/src/question-card.test.ts`'s own "CONCURRENT" test
// asserts the identical fixture (kind=question, status=decided, chosen on both options from
// "aaa"/"zzz") resolves option2/zzz as the winner. Named here so a reader who changes one and
// not the other notices the drift in this comment, not just in a diff.
test("CONCURRENT: mint order does not change which option's claim reads effective", () => {
  // Same fixture, but with the SECOND transaction's mark minted FIRST -- proves the resolution
  // is not "whichever `blockMarks` happens to walk first" (arrival/doc order), by construction:
  // `doc.markOps` order now differs from the previous test's, and the answer must not.
  let d = doc(
    marker(pid("s", 0), "list"),
    marker(pid("julian", 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid("julian", 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
    marker(pid("s", 40), "list-item", {}, pid("s", 30)),
    text(pid("s", 41), "Wait a week"),
  );
  const qOff = offsetOf(d, pid("julian", 1))!;
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question")));
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "status", pid("mark", 1), "decided")));
  const option2Off = offsetOf(d, pid("s", 40))!;
  const option1Off = offsetOf(d, pid("s", 31))!;
  d = apply(d, tx({ agent: "zzz", origin: "test" }, addMark(d, option2Off, option2Off + 1, "chosen", pid("zzz", 0), true))); // FIRST this time
  d = apply(d, tx({ agent: "aaa", origin: "test" }, addMark(d, option1Off, option1Off + 1, "chosen", pid("aaa", 0), true)));

  const reading1 = blockMarks(d, rowFor(d, pid("s", 31)));
  const reading2 = blockMarks(d, rowFor(d, pid("s", 40)));
  assert.equal(reading1.state.find((m) => m.type === "chosen")!.effective, false, "STILL shadowed, unchanged by mint order");
  assert.equal(reading2.state.find((m) => m.type === "chosen")!.effective, true, "STILL option2/zzz, unchanged by mint order");
});
