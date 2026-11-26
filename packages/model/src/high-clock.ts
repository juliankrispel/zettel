import type { Doc } from "./doc.js";
import { clockOf, validClock } from "./ids.js";
import type { Op } from "./ops.js";
import type { IslandRun, Run } from "./runs.js";

// An upper bound on every Lamport clock a document holds, and on the clock of every transaction
// applied to reach it: every run's liveness stamp (tombstones included), every mark op's id, every
// numeric `clock` found anywhere in an island's props, and every slot of every placed and unplaced
// island, recursively. An editor engine mints its next write above this. A clockless document
// read cold is 0.
//
// Island props are scanned STRUCTURALLY — through plain objects and arrays, taking any object's
// numeric `clock` field — and never through an island facet. A facet-driven walk made the value
// depend on which types happened to be registered when it first ran (and the memo then kept that
// answer), and a facet that throws on malformed peer props would throw here, inside `apply`.
// Over-reporting is safe: the value only has to be at least every clock present.
//
// A deliberate whole-document walk, memoized per Doc value; `apply` carries the memo forward so
// the walk is paid once, not once per transaction. A carried value also includes the clocks of
// the transactions applied since, so it can exceed a cold walk of the same document.
const memo = new WeakMap<Doc, number>();

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

// THE props walker: calls `visit` on every plain object reachable from `v` through plain objects
// and arrays, in no promised order. Iterative, with an explicit stack: props arrive from peers, so
// their depth is the peer's to choose, and a recursive walk overflowed the call stack at about
// 8000 levels — inside `apply`, which runs this over inserted content.
const visitPropsObjects = (v: unknown, visit: (obj: Record<string, unknown>) => void): void => {
  const stack: unknown[] = [v];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
    } else if (isPlainObject(cur)) {
      visit(cur);
      for (const key of Object.keys(cur)) stack.push(cur[key]);
    }
  }
};

// The highest valid `clock` field (`validClock`) carried by any object inside `v`, 0 if none.
const propsHigh = (v: unknown): number => {
  let high = 0;
  visitPropsObjects(v, (obj) => { high = Math.max(high, validClock(obj["clock"])); });
  return high;
};

const walkIsland = (isl: IslandRun): number => {
  let high = Math.max(clockOf(isl.livenessId), propsHigh(isl.props));
  for (const slot of Object.values(isl.slots)) high = Math.max(high, walk(slot));
  return high;
};

const walkRun = (run: Run): number =>
  run.kind === "island" ? walkIsland(run) : clockOf(run.livenessId);

const walk = (doc: Doc): number => {
  let high = 0;
  for (const run of doc.store.runs()) high = Math.max(high, walkRun(run));
  for (const op of doc.markOps) high = Math.max(high, clockOf(op.id));
  for (const isl of doc.unplaced.values()) high = Math.max(high, walkIsland(isl));
  return high;
};

export const highClock = (doc: Doc): number => {
  const known = memo.get(doc);
  if (known !== undefined) return known;
  const high = walk(doc);
  memo.set(doc, high);
  return high;
};

// The highest clock in content a transaction's ops insert (inserted runs, recursively through
// island props and slots, and each filed island): bounded by the transaction, never the document.
// The same scan as the walk, so a carried value is never below a cold one.
const insertedHigh = (ops: readonly Op[]): number => {
  let high = 0;
  for (const op of ops) {
    if (op.op === "splice") for (const run of op.insert?.content ?? []) high = Math.max(high, walkRun(run));
    else if (op.op === "island-file") high = Math.max(high, walkIsland(op.island));
  }
  return high;
};

// Called by `apply`: if `before`'s value is already known, `after`'s is the max of it, the
// transaction's clock and the clocks of content its ops insert; no walk of the document.
export const carryHighClock = (before: Doc, after: Doc, clock: number, ops: readonly Op[]): void => {
  if (after === before) return;
  const known = memo.get(before);
  if (known === undefined) return;
  memo.set(after, Math.max(known, clock, insertedHigh(ops)));
};
