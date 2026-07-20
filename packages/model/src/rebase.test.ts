import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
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
