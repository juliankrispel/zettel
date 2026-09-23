// SCALING GATE for the diff reading (ADR 022's enforcement rule: pin a CALL COUNT, never wall
// time, so a regression cannot hide behind a fast machine).
//
// The reading must cost ONE pass over the runs however many writes the change set names. A linear
// membership scan per run would make it O(runs x writes) -- worst on exactly the records that have
// the most history, and invisible on any fixture with a handful of writes.
//
// What is counted: calls to `store.runs()`, the walk `segment` makes. The bound is stated in terms
// of the WALK ONLY -- if the count grows with the number of writes, the per-run scan is back.
import { expect, test } from "vitest";
import { pid, text, marker, doc, type Doc, type RunStore } from "@zettel/model";
import { diffReading } from "./diff-reading.js";
import type { ChangeSet } from "./change-set.js";

// The store is a FROZEN object of closures, so a Proxy trips the invariant check on its
// non-configurable members. A spread clone with one member replaced is both simpler and faithful
// (the pattern segment-scaling.test.ts established).
const countingDoc = (d: Doc): { doc: Doc; walks: () => number } => {
  let n = 0;
  const inner = d.store.runs.bind(d.store);
  const store: RunStore = { ...d.store, runs: () => { n++; return inner(); } };
  return { doc: { ...d, store }, walks: () => n };
};

const fixture = (): Doc => doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "hello world"));
const writes = (k: number): ChangeSet =>
  ({ writes: Array.from({ length: k }, (_, i) => ({ agent: `seat${i}`, from: i * 10, to: i * 10 + 9 })) });

test("the walk does not grow with the number of writes named", () => {
  const counts = [1, 64, 1024].map((k) => {
    const c = countingDoc(fixture());
    diffReading(c.doc, writes(k));
    return c.walks();
  });

  expect(counts[1]).toBe(counts[0]);
  expect(counts[2]).toBe(counts[0]);
});

test("the same doc and the same change set are read once", () => {
  const c = countingDoc(fixture());
  const changes = writes(4);

  diffReading(c.doc, changes);
  const after = c.walks();
  diffReading(c.doc, { writes: [...changes.writes].reverse() }); // the same SET, a different order

  expect(c.walks()).toBe(after);
});

// A MEMO THAT CANNOT TELL TWO SETS APART IS WORSE THAN NO MEMO: it would serve one reading as the
// answer to a different question.
test("a different change set is read afresh", () => {
  const c = countingDoc(fixture());

  diffReading(c.doc, { writes: [{ agent: "alex", from: 12, to: 19 }] });
  const after = c.walks();
  diffReading(c.doc, { writes: [{ agent: "alex", from: 12, to: 20 }] });

  expect(c.walks()).toBeGreaterThan(after);
});

// Decorations are caller state that changes per keystroke; a reading cached across them would be
// served stale.
test("a decorated reading is not served from the memo", () => {
  const c = countingDoc(fixture());
  const changes = writes(2);

  diffReading(c.doc, changes);
  const after = c.walks();
  diffReading(c.doc, changes, [{ block: pid("m", 0), from: 0, to: 2, className: "x" }]);

  expect(c.walks()).toBeGreaterThan(after);
});
