import { describe, expect, test } from "vitest";
import { pid } from "./ids.js";
import { doc, marker, text } from "./fixtures.js";
import { attributesAt, retireMark, turnInto, type MarkOp } from "./marks.js";
import { addMark } from "@zettel/test-islands/bound";
import { markAuthorOf } from "./attribution.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { effectiveOf, foldTxn, recomputeIndex } from "./reading-index.js";
import type { Doc } from "./doc.js";
import { serializePositionId } from "./ids.js";

// A mark is a last-writer-wins claim decided by the transaction's Lamport clock first and the
// writer's name only on a tie. The mark branch of `applyOp` stamps `meta.clock` onto the op id.

const base: Doc = doc(text(pid("t", 0), "abcdef"));
const meta = (peer: string, clock: number | undefined) =>
  clock === undefined ? { origin: "t", peer } : { origin: "t", peer, clock };
const add = (peer: string, counter: number, clock: number, value: string): Transaction =>
  tx(meta(peer, clock), addMark(base, 1, 4, "bold", pid(peer, counter), value));

describe("marks decided by clock", () => {
  test("the later clock wins a mark, whatever the names", () => {
    const d = apply(apply(base, add("z", 1, 1, "high")), add("a", 1, 2, "low"));
    expect(attributesAt(d, 1)["bold"]).toBe("low");
  });
  test("order of arrival does not change the winner", () => {
    const zFirst = apply(apply(base, add("z", 1, 1, "high")), add("a", 1, 2, "low"));
    const aFirst = apply(apply(base, add("a", 1, 2, "low")), add("z", 1, 1, "high"));
    for (let o = 0; o < 6; o++) expect(attributesAt(aFirst, o)).toEqual(attributesAt(zFirst, o));
    expect(attributesAt(aFirst, 2)["bold"]).toBe("low");
  });
  test("equal clocks fall back to name", () => {
    const d = apply(apply(base, add("a", 1, 4, "low")), add("z", 1, 4, "high"));
    expect(attributesAt(d, 1)["bold"]).toBe("high");
  });
  test("a clockless transaction reads as clock 0 and keeps the name order", () => {
    const d = apply(
      apply(base, tx(meta("z", undefined), addMark(base, 1, 4, "bold", pid("z", 1), "high"))),
      tx(meta("a", undefined), addMark(base, 1, 4, "bold", pid("a", 1), "low")),
    );
    expect(attributesAt(d, 1)["bold"]).toBe("high");
    expect(d.markOps.every((m) => !("clock" in m.id))).toBe(true);
  });
  test("attribution names the clock winner", () => {
    const d = apply(apply(base, add("z", 1, 1, "high")), add("a", 1, 2, "low"));
    expect(markAuthorOf(d, 1, "bold")).toBe("a");
  });
  test("retirement by name still retires regardless of clock", () => {
    const d1 = apply(base, add("z", 1, 9, "high"));
    const target: MarkOp = d1.markOps[0]!;
    const d2 = apply(d1, tx(meta("a", 1), retireMark(target, pid("a", 2))));
    expect(attributesAt(d2, 1)["bold"]).toBeUndefined();
  });
});

describe("the reading index picks the clock winner", () => {
  const blocks = (): Doc => doc(marker(pid("t", 1), "paragraph"), text(pid("t", 2), "abc"));
  test("blockType: fold equals recompute and the later clock wins", () => {
    const start = blocks();
    const hi = tx(meta("z", 1), turnInto(start, pid("t", 1), "heading", pid("z", 1)));
    const lo = tx(meta("a", 2), turnInto(start, pid("t", 1), "list-item", pid("a", 1)));
    let d = start;
    let state = recomputeIndex(start);
    for (const t of [hi, lo]) {
      d = apply(d, t);
      state = foldTxn(state, t);
      expect(state).toEqual(recomputeIndex(d));
    }
    const entry = state.byMarker.get(serializePositionId(pid("t", 1)))!;
    expect(effectiveOf(entry)?.type).toBe("list-item");
  });
});
