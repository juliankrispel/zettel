// Plain `apply` converges for any order in which each transaction arrives after what it names.
// Peers here are real txn loops: each edits its own replica, takes in other peers' transactions
// through `applyExternal` (so its ids outrank what it has seen), and undoes and redoes.
import { expect, test } from "vitest";
import fc from "fast-check";
import {
  doc, marker, pid, positionCount, serialize, spliceAt, sumTree, text, tx,
  type Doc, type PositionId, type Splice, type Transaction,
} from "@zettel/model";
import type { TxnLoop } from "@zettel/editor-core";
import { addMark, createTxnLoop, removeMark } from "@zettel/test-islands/bound";
import { opDeps, rawDeliver } from "./delivery-order.js";

// The position ids a transaction needs present before it can be delivered raw: every op's
// own ids plus the island its path enters.
const deps = (t: Transaction): (PositionId | "doc-start")[] =>
  t.ops.flatMap((op) => [...(op.path?.length ? [op.path[0]!.islandId] : []), ...opDeps(op)]);

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abcd"));
const sumTreeBase: Doc = { ...base, store: sumTree([...base.store.runs()]) };
const PEERS = ["a", "b", "c"] as const;

type Step =
  | { kind: "insert"; at: number; s: string }
  | { kind: "split"; at: number }
  | { kind: "delete"; at: number; n: number }
  | { kind: "mark"; at: number; n: number; remove: boolean }
  | { kind: "undo" | "redo" }
  | { kind: "sync"; from: number };

const arbStep: fc.Arbitrary<{ who: number; step: Step }> = fc.record({
  who: fc.nat({ max: PEERS.length - 1 }),
  step: fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("insert" as const), at: fc.nat(), s: fc.stringMatching(/^[A-Z]{1,3}$/) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant("split" as const), at: fc.nat() }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constant("delete" as const), at: fc.nat(), n: fc.integer({ min: 1, max: 3 }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant("mark" as const), at: fc.nat(), n: fc.integer({ min: 1, max: 3 }), remove: fc.boolean() }) },
    { weight: 2, arbitrary: fc.record({ kind: fc.constantFrom("undo" as const, "redo" as const) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant("sync" as const), from: fc.nat({ max: PEERS.length - 1 }) }) },
  ),
});

interface Peer { readonly loop: TxnLoop; readonly known: Transaction[] }

// What each transaction's author had integrated when it was made (for the non-vacuity count).
const seenBy = new WeakMap<Transaction, ReadonlySet<Transaction>>();

// Runs the steps and returns every transaction any peer produced, in production order.
const runHistory = (steps: readonly { who: number; step: Step }[]): Transaction[] => {
  const all: Transaction[] = [];
  const peers: Peer[] = PEERS.map((peer) => {
    const loop = createTxnLoop(base, { peer });
    const known: Transaction[] = [];
    loop.onCommit((t) => { seenBy.set(t, new Set(known)); known.push(t); all.push(t); });
    return { loop, known };
  });
  for (const { who, step } of steps) {
    const { loop, known } = peers[who]!;
    const d = loop.getDoc(), n = positionCount(d), peer = PEERS[who]!;
    const at = "at" in step ? step.at % (n + 1) : 0;
    if (step.kind === "insert") {
      loop.commit(tx({ origin: peer, peer }, spliceAt(d, at, 0, [text(loop.alloc.alloc(step.s.length)[0]!, step.s)])), "edit");
    } else if (step.kind === "split") {
      loop.commit(tx({ origin: peer, peer }, spliceAt(d, at, 0, [marker(loop.alloc.alloc(1)[0]!, "paragraph")])), "edit");
    } else if (step.kind === "delete") {
      const del = Math.min(step.n, n - at);
      if (del > 0) loop.commit(tx({ origin: peer, peer }, spliceAt(d, at, del, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");
    } else if (step.kind === "mark") {
      const hi = Math.min(at + step.n, n), id = loop.alloc.alloc(1)[0]!;
      if (hi > at) loop.commit(tx({ origin: peer, peer }, step.remove ? removeMark(d, at, hi, "bold", id) : addMark(d, at, hi, "bold", id, true)), "edit");
    } else if (step.kind === "sync") {
      const have = new Set(known);
      const fresh = peers[step.from]!.known.filter((t) => !have.has(t));
      loop.applyExternal(fresh, {});
      known.push(...fresh);
    } else loop.undoRedo(step.kind);
    loop.drainCommits();
  }
  return all;
};

const key = (id: PositionId): string => `${id.peer}:${id.counter}`;

// `picked` plus, transitively, every transaction that inserted an id one of them names.
const closeUnderNames = (all: readonly Transaction[], picked: readonly Transaction[]): Transaction[] => {
  const creator = new Map<string, Transaction>();
  for (const t of all) for (const op of t.ops) {
    if (op.op !== "splice" || !op.insert) continue;
    for (const r of op.insert.content) {
      if (r.kind !== "text") creator.set(key(r.id), t);
      else for (let i = 0; i < r.text.length; i++) creator.set(key(pid(r.startId.peer, r.startId.counter + i)), t);
    }
  }
  const out = new Set(picked);
  for (const t of out) for (const d of deps(t)) {
    const c = d === "doc-start" ? undefined : creator.get(key(d));
    if (c) out.add(c);
  }
  return all.filter((t) => out.has(t));
};

const arbSubset: fc.Arbitrary<Transaction[]> = fc.array(arbStep, { minLength: 4, maxLength: 30, size: "medium" })
  .map(runHistory)
  .chain((all) => fc.subarray(all, { minLength: Math.floor(all.length / 2) }).map((picked) => closeUnderNames(all, picked)));

// Non-vacuity, measured over a fixed-seed sample: subsets mix peers, carry undo's revives and
// block splits, and hold two concurrent inserts (neither author had seen the other) at one anchor.
test("the subset corpus mixes peers, revives, block splits and concurrent same-anchor inserts", () => {
  const sample = fc.sample(arbSubset, { numRuns: 500, seed: 1 });
  const share = (p: (s: Transaction[]) => boolean): number => sample.filter(p).length / sample.length;
  const splices = (s: Transaction[]) => s.flatMap((t) => t.ops.flatMap((o) => (o.op === "splice" ? [{ t, o }] : [])));
  const anchor = (o: Splice): string => JSON.stringify(o.insert?.after);
  const concurrent = (x: Transaction, y: Transaction): boolean => !seenBy.get(x)!.has(y) && !seenBy.get(y)!.has(x);
  expect(share((s) => new Set(s.map((t) => t.meta.peer)).size > 1)).toBeGreaterThan(0.5);
  expect(share((s) => splices(s).some(({ o }) => (o.reviveIds?.length ?? 0) > 0))).toBeGreaterThan(0.05);
  expect(share((s) => splices(s).some(({ o }) => o.insert?.content.some((r) => r.kind === "marker")))).toBeGreaterThan(0.5);
  expect(share((s) => {
    const ins = splices(s).filter(({ o }) => o.insert);
    return ins.some((x) => ins.some((y) => x.t !== y.t && anchor(x.o) === anchor(y.o) && concurrent(x.t, y.t)));
  })).toBeGreaterThan(0.1);
});

test("any valid subset of transactions, applied in any valid order, gives one doc", () => {
  fc.assert(
    fc.property(
      arbSubset.chain((subset) => fc.tuple(
        fc.shuffledSubarray(subset, { minLength: subset.length }),
        fc.shuffledSubarray(subset, { minLength: subset.length }),
      )),
      ([o1, o2]) => {
        const s1 = serialize(rawDeliver(base, o1)), s2 = serialize(rawDeliver(sumTreeBase, o2));
        if (s1 !== s2) throw new Error(`divergence:\n  1=${s1}\n  2=${s2}`);
      },
    ),
    { numRuns: 1000 },
  );
});
