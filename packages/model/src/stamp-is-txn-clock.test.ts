// A stored register stamp carries the TRANSACTION's clock and nothing else: a clock that rides in
// on the op's own id is stripped, so a clockless transaction stores no clock however its ids
// arrived, and the high-water mark a carry reports is the one a cold walk finds. `applyOp` and the
// reading index's fold make the same choice, so they cannot disagree on a winner.
import { describe, expect, test } from "vitest";
import {
  apply, deserialize, doc, effectiveOf, foldTxn, highClock, isDeleted, marker, pid, recomputeIndex,
  serialize, serializePositionId, text, turnInto, type Doc, type Transaction,
} from "./index.js";
import { addMark } from "@zettel/test-islands/bound";

const clocked = (peer: string, counter: number, clock: number) => ({ peer, counter, clock });
const cold = (d: Doc): Doc => deserialize(serialize(d));

describe("a stamp is the transaction's clock", () => {
  test("a clockless splice whose livenessId carries a clock stores none, and cold highClock equals carried", () => {
    const P = pid("s", 1);
    const base = doc(marker(pid("s", 0), "paragraph"), text(P, "hello"));
    expect(highClock(base)).toBe(0);
    const t: Transaction = { meta: { origin: "peer", peer: "p" }, ops: [{ op: "splice", deleteIds: [P], livenessId: clocked("p", 2, 7) }] };
    const out = apply(base, t);
    expect(isDeleted(out, P)).toBe(true);
    expect(serialize(out)).not.toContain("clock");
    expect(highClock(cold(out))).toBe(highClock(out));
    expect(highClock(out)).toBe(0);
  });

  test("a clockless mark whose id carries a clock stores none, and cold highClock equals carried", () => {
    const base = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "hello"));
    expect(highClock(base)).toBe(0);
    const out = apply(base, { meta: { origin: "peer", peer: "p" }, ops: [addMark(base, 1, 4, "bold", clocked("p", 1, 7), true)] });
    expect(out.markOps.map((m) => "clock" in m.id)).toEqual([false]);
    expect(highClock(cold(out))).toBe(highClock(out));
    expect(highClock(out)).toBe(0);
  });

  test("a clocked transaction stores its own clock, not the op id's", () => {
    const P = pid("s", 1);
    const base = doc(marker(pid("s", 0), "paragraph"), text(P, "hello"));
    const out = apply(base, { meta: { origin: "peer", peer: "p", clock: 3 }, ops: [{ op: "splice", deleteIds: [P], livenessId: clocked("p", 2, 7) }] });
    expect(highClock(cold(out))).toBe(3);
  });

  test("the reading index's fold strips the op id's clock the same way", () => {
    const M = pid("s", 2);
    const base = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "x"), marker(M, "paragraph"));
    // Both claims are clockless transactions, so the name decides: "b" wins over "a" whatever
    // clock "a"'s op id carried in with.
    const ta: Transaction = { meta: { origin: "peer", peer: "a" }, ops: [turnInto(base, M, "heading", clocked("a", 1, 7))] };
    const tb: Transaction = { meta: { origin: "peer", peer: "b" }, ops: [turnInto(base, M, "blockquote", pid("b", 1))] };
    const out = apply(apply(base, ta), tb);
    const folded = foldTxn(foldTxn(recomputeIndex(base), ta), tb);
    const key = serializePositionId(M);
    expect(effectiveOf(recomputeIndex(out).byMarker.get(key)!)?.type).toBe("blockquote");
    expect(effectiveOf(folded.byMarker.get(key)!)?.type).toBe("blockquote");
  });
});
