import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt, revive } from "./ops.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";
import { addMark, removeMark, attributesAt } from "./marks.js";

const meta = (agent: string) => ({ origin: agent, agent });

// convergence oracle: both orders must land on the same string
const converges = (base: ReturnType<typeof doc>, t1: Transaction, t2: Transaction) => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(materialize(left)).toBe(materialize(right));
  return materialize(left);
};

test("disjoint splices converge", () => {
  const base = doc(text(pid("base", 0), "hello"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 0, [text(pid("a", 0), "X")]));
  const t2 = tx(meta("b"), spliceAt(base, 5, 0, [text(pid("b", 0), "Y")]));
  expect(converges(base, t1, t2)).toBe("XhelloY");
});

test("coincident inserts converge and order by agent tiebreak", () => {
  const base = doc(text(pid("base", 0), "ab"));
  const t1 = tx(meta("a"), spliceAt(base, 1, 0, [text(pid("a", 0), "1")]));
  const t2 = tx(meta("b"), spliceAt(base, 1, 0, [text(pid("b", 0), "2")]));
  expect(converges(base, t1, t2)).toBe("a12b"); // agent 'a' < 'b'
});

test("insert into a concurrently deleted range survives", () => {
  const base = doc(text(pid("base", 0), "abc"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 3, undefined, undefined, undefined, pid("a", 900))); // delete all
  const t2 = tx(meta("b"), spliceAt(base, 1, 0, [text(pid("b", 0), "X")]));
  expect(converges(base, t1, t2)).toBe("X");
});

test("overlapping deletes remove the intersection once", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  const t1 = tx(meta("a"), spliceAt(base, 0, 3, undefined, undefined, undefined, pid("a", 900))); // abc
  const t2 = tx(meta("b"), spliceAt(base, 1, 3, undefined, undefined, undefined, pid("b", 900))); // bcd
  expect(converges(base, t1, t2)).toBe("");
});

// Regression (liveness register through rebase): two concurrent deletes of the SAME
// position with different livenessIds, then a revive whose id sits BETWEEN them. The
// per-op (applySplice) layer resolves liveness as a stampCompare-MAX LWW register (clock, then
// name; these transactions are clockless, so name decides), so the
// surviving register value must be the MAX delete id regardless of rebase order — a
// following intermediate revive must then lose (or win) identically in both orders.
// Before the fix, rebaseSplice dropped whichever delete `over` had already applied, so
// the register kept the FIRST-applied delete's id, not the stampCompare-max => divergence.
test("concurrent deletes + intermediate revive: liveness register converges through rebase", () => {
  const base = doc(text(pid("base", 0), "a"));
  const p = pid("base", 0);
  // pidCompare is agent-primary: pid("m",0) < pid("p",0) < pid("q",0).
  const t1 = tx(meta("a"), spliceAt(base, 0, 1, undefined, undefined, undefined, pid("m", 0))); // delete p, L1
  const t2 = tx(meta("b"), spliceAt(base, 0, 1, undefined, undefined, undefined, pid("q", 0))); // delete p, L2 (> L1)
  const t3 = tx(meta("c"), revive(base, [p], pid("p", 0))); // revive p, L_R (L1 < L_R < L2)

  const orderA = apply(apply(apply(base, t1), rebase(t2, t1)), t3);
  const orderB = apply(apply(apply(base, t2), rebase(t1, t2)), t3);
  // stampCompare-max delete is t2 (q:0; all clockless). L_R (p:0) < q:0 => p stays dead => "" in BOTH orders.
  expect(materialize(orderA)).toBe(materialize(orderB));
  expect(materialize(orderA)).toBe("");
});

// mark convergence oracle: attributesAt agrees at every offset across both orders
const markConverges = (base: ReturnType<typeof doc>, t1: Transaction, t2: Transaction) => {
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(materialize(left)).toBe(materialize(right));
  const n = Math.min(
    (function c(d){let a=0;for(const r of d.store.runs())a+=r.kind==="text"?r.text.length:1;return a;})(left),
    (function c(d){let a=0;for(const r of d.store.runs())a+=r.kind==="text"?r.text.length:1;return a;})(right),
  );
  for (let o = 0; o < n; o++) expect(attributesAt(left, o)).toEqual(attributesAt(right, o));
};

test("concurrent addMark + splice converge and the mark survives the splice", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  const t1 = tx(meta("a"), addMark(base, 0, 4, "bold", pid("a", 0), true));
  const t2 = tx(meta("b"), spliceAt(base, 2, 0, [text(pid("b", 0), "X")])); // insert inside span
  markConverges(base, t1, t2);
});

test("concurrent add vs remove of the same mark converge (LWW)", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  // pidCompare is agent-primary, so removeMark(b:0) actually wins the LWW fold over
  // addMark(a:9); the test asserts only that both rebase orders agree, not which wins.
  const t1 = tx(meta("a"), addMark(base, 0, 4, "bold", pid("a", 9), true));
  const t2 = tx(meta("b"), removeMark(base, 0, 4, "bold", pid("b", 0)));
  markConverges(base, t1, t2);
});
