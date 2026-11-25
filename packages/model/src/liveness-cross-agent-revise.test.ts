import { expect, test } from "vitest";
import { pid, pidCompare, type PositionId } from "./ids.js";
import { text, marker } from "./fixtures.js";
import { isDeleted, materialize, type Doc } from "./doc.js";
import { applyOp, revive, type Op } from "./ops.js";
import { arrayStore } from "./array-store.js";
import { sumTree } from "./sumtree.js";
import type { Run } from "./runs.js";

// ── Field incident, 2026-08-18: interleaved corruption in a cross-agent revise ─────────────
//
// `liveness-register.test.ts` pins the cross-agent asymmetry ONE ATOM AT A TIME, which is why
// its MIRROR case reads as a curiosity rather than a hazard: a single character that refuses to
// die is a shrug. This file pins the same rule at the scale the field failure actually had, where
// it stops being a curiosity.
//
// A whole-block revise is not a delete. It is delete-old + insert-new, one splice per diff run,
// and the two halves are governed by DIFFERENT rules: the insert always lands (creation asserts
// no liveness and so has nothing to lose), while each delete must WIN a `pidCompare` register
// race to take effect. When the deletes lose and the inserts land, the block does not keep its
// old text and it does not get its new text — it gets BOTH, shuffled together run by run at the
// diff's own boundaries. That third outcome is what nobody predicted, and it is unreachable
// from a one-atom fixture: interleaving needs at least two runs to interleave.
//
// Reproduced from `docs/threads-leave-the-sequence.zettel`, block `18382.YWR2aXNvci9jbGF1ZGU`:
// seat `advisor/claude` revised a paragraph whose positions seat `julian` had last stamped via
// an undo. All 227 of the revise's deletes lost the register race; all of its inserts landed.
// See `docs/mark-lww-atemporality-finding.md` § "Field corruption 1".

const onBoth = (runs: readonly Run[]): Doc[] => [
  { store: arrayStore(runs), markOps: [], unplaced: new Map() },
  { store: sumTree(runs), markOps: [], unplaced: new Map() },
];

// The two seats, named for what the comparator does with them rather than for the incident:
// `pidCompare` is agent-first, so "advisor/claude" can never outrank "julian" at any counter.
const LOW = "advisor/claude";
const HIGH = "julian";

/** One diff run of a whole-block revise: drop these old ids, put this new text after `after`. */
const reviseRun = (
  deleteIds: PositionId[], after: PositionId, startId: PositionId, newText: string, livenessId: PositionId,
): Op => ({
  op: "splice",
  deleteIds,
  livenessId,
  insert: { after, content: [text(startId, newText)] },
});

// The block as it stood: a paragraph marker plus two text runs, all authored by LOW.
const OLD_A = pid(LOW, 1), OLD_B = pid(LOW, 5); // "keep" = 1..4, "drop" = 5..8
const baseRuns: Run[] = [marker(pid(LOW, 0), "paragraph"), text(OLD_A, "keep"), text(OLD_B, "drop")];
const oldIds = (start: PositionId, n: number): PositionId[] =>
  Array.from({ length: n }, (_, i) => pid(start.agent, start.counter + i));

/**
 * Apply ops to a fresh base on both backends; assert the backends agree; return the block BODY.
 *
 * `materialize` renders the paragraph marker as a leading `" "`. Stripping it here — after
 * asserting it is still there — keeps the expectations below about the text under test, and keeps
 * a reader from mistaking that space for part of the corruption this file is about.
 */
const readAfter = (ops: Op[]): string => {
  const readings = onBoth(baseRuns).map((base) => materialize(ops.reduce((d, op) => applyOp(d, op), base)));
  expect(readings[1]).toBe(readings[0]); // arrayStore ≡ sumTree
  const full = readings[0]!;
  expect(full.startsWith(" ")).toBe(true); // the marker survived; only the body varies below
  return full.slice(1);
};

// The revise itself, identical in every test below except for the seat stamped on its deletes.
// Two diff runs, mirroring the shape the CLI's legacy whole-block door emits: each run anchors its
// insert after an OLD position and deletes the old positions that follow. That anchoring is what
// makes the failure a WEAVE rather than a clean prepend — the new text is threaded into the old
// text's own gaps, so when the deletes lose there is no seam to cut along. Anchoring the second run
// after the first run's own output instead would pile the new text up in one block and understate
// the damage, which is precisely the mistake this comment exists to stop.
const revise = (seat: string): Op[] => [
  reviseRun(oldIds(OLD_A, 4), pid(LOW, 0), pid(seat, 900), "NEW1", pid(seat, 910)),
  reviseRun(oldIds(OLD_B, 4), pid(LOW, 4), pid(seat, 920), "NEW2", pid(seat, 930)),
];

test("baseline: with no prior liveness claim, the revise replaces the block cleanly", () => {
  // The control. Freshly-inserted atoms carry NO livenessId (−∞), so every delete outranks it and
  // the door does exactly what its receipt says. This is the world the receipt assumes it is in.
  expect(readAfter(revise(LOW))).toBe("NEW1NEW2");
});

test("FIELD FAILURE: a higher-agent revive makes the revise interleave old and new text", () => {
  // Seat HIGH deletes the block and immediately undoes itself — a no-op to any reader, but the
  // undo stamps every position with a livenessId that LOW can never outrank.
  const watermarked: Op[] = [
    { op: "splice", deleteIds: [...oldIds(OLD_A, 4), ...oldIds(OLD_B, 4)], livenessId: pid(HIGH, 450) },
    revive({ store: arrayStore(baseRuns), markOps: [], unplaced: new Map() }, [...oldIds(OLD_A, 4), ...oldIds(OLD_B, 4)], pid(HIGH, 452)),
  ];
  // The watermark is invisible in the reading: the block is byte-identical to where it started.
  expect(readAfter(watermarked)).toBe("keepdrop");

  // Now LOW revises. Its inserts land; its deletes lose. Neither the old block nor the new one.
  const after = readAfter([...watermarked, ...revise(LOW)]);
  expect(after).toBe("NEW1keepNEW2drop");
  expect(after).not.toBe("NEW1NEW2"); // not what the door reported
  expect(after).not.toBe("keepdrop"); // and not a clean refusal either
});

test("the same revise, from a seat that outranks the watermark, replaces the block cleanly", () => {
  // The single-variable control for the test above: identical base, identical watermark, identical
  // deleteIds and insert anchors — ONLY the seat stamped on the ops changes. This is the model-scale
  // form of the record-scale probe that re-seated the live revise's livenessIds and recovered the
  // intended paragraph, which is what makes the seat name the cause rather than a correlate.
  const watermarked: Op[] = [
    { op: "splice", deleteIds: [...oldIds(OLD_A, 4), ...oldIds(OLD_B, 4)], livenessId: pid(HIGH, 450) },
    revive({ store: arrayStore(baseRuns), markOps: [], unplaced: new Map() }, [...oldIds(OLD_A, 4), ...oldIds(OLD_B, 4)], pid(HIGH, 452)),
  ];
  expect(readAfter([...watermarked, ...revise("zz/claude")])).toBe("NEW1NEW2");
});

test("the bar is PERMANENT, not a race: no counter LOW can ever mint wins the position", () => {
  // A race is a timing problem, and a timing problem can be retried. This is not one. Because
  // `pidCompare` compares agent first and counter only as a tiebreak, EVERY counter in LOW's
  // space — including ones it has not spent yet — loses to a single HIGH stamp. Waiting, retrying,
  // or re-reading changes nothing; the seat is barred from that position for the life of the record.
  const stamp = pid(HIGH, 0); // HIGH's *lowest possible* counter, against LOW's highest
  for (const counter of [0, 1, 452, 20_000, Number.MAX_SAFE_INTEGER]) {
    expect(pidCompare(pid(LOW, counter), stamp)).toBeLessThan(0);
  }
  const revived = onBoth(baseRuns).map((base) => {
    const watermarked = applyOp(
      applyOp(base, { op: "splice", deleteIds: oldIds(OLD_A, 4), livenessId: pid(HIGH, 0) }),
      revive(base, oldIds(OLD_A, 4), pid(HIGH, 1)),
    );
    // LOW tries again at the largest counter it could ever hold. Still live.
    const retried = applyOp(watermarked, {
      op: "splice", deleteIds: oldIds(OLD_A, 4), livenessId: pid(LOW, Number.MAX_SAFE_INTEGER),
    });
    return isDeleted(retried, OLD_A);
  });
  expect(revived).toEqual([false, false]);
});
