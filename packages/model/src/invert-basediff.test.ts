import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text } from "./fixtures.js";
import { tx, apply, invert, type Transaction } from "./transaction.js";
import { attributesAt, addMark } from "./marks.js";
import { spliceAt } from "./ops.js";
import { type Doc, positionCount } from "./doc.js";

// Effective-marks + live-atoms dump (live-only: undo-of-insert leaves an in-place tombstone,
// so `restored` legitimately carries more dead atoms than `before`).
const dump = (d: Doc): string => {
  const atoms: string[] = [];
  for (const r of d.store.runs()) {
    if (r.deleted || r.kind !== "text") continue;
    for (let i = 0; i < r.text.length; i++) atoms.push(`${r.startId.agent}:${r.startId.counter + i}:${r.text[i]}`);
  }
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return `[${atoms.join(",")}][${attrs.join(",")}]`;
};

// Build the reproduced burst: mark bold@[1,2), insert 'B'@0, delete@3, mark bold@[2,3) (redundant).
const buildBurst = (before: Doc): Transaction => {
  let p = before;
  const ops = [] as Parameters<typeof tx>[1][];
  const step = (op: Parameters<typeof tx>[1]) => { ops.push(op); p = apply(p, tx({ origin: "op", agent: "z" }, op)); };
  step(addMark(p, 1, 2, "bold", pid("z", 0), true));
  step(spliceAt(p, 0, 0, [text(pid("z", 1), "B")], undefined, undefined));
  step(spliceAt(p, 3, 1, undefined, undefined, undefined, pid("z", 2)));
  step(addMark(p, 2, 3, "bold", pid("z", 3), true));
  return tx({ origin: "burst", agent: "z" }, ...ops);
};

const roundTrips = (before: Doc, alloc?: ReturnType<typeof createAllocator>): boolean => {
  const t = buildBurst(before);
  const after = apply(before, t);
  const inv = invert(t, before, alloc);
  if (inv.barrier !== false) throw new Error("burst reported as barrier");
  return dump(apply(after, inv.tx)) === dump(before);
};

test("REGRESSION: multi-mark + delete + revive round-trips (shared session allocator)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, createAllocator("z", 1000))).toBe(true);
});

test("REGRESSION: multi-mark + delete + revive round-trips (allocator-less fallback)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, undefined)).toBe(true);
});
