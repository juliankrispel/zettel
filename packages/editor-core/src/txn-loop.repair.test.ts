import { expect, test } from "vitest";
import {
  createDoc, doc, marker, materialize, pid, positionCount, spliceAt, sumTree, text, tx,
  type Run, type RunStore, type Transaction,
} from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";

const wrapRunsCount = (base: RunStore): { store: RunStore; calls: () => number; reset: () => void } => {
  let n = 0;
  const wrap = (s: RunStore): RunStore => {
    function* counted(): Generator<Run> {
      n++;
      yield* s.runs();
    }
    return Object.freeze({
      ...s,
      runs: counted,
      applySplice: (...args: Parameters<RunStore["applySplice"]>) => wrap(s.applySplice(...args)),
      replaceRun: (...args: Parameters<RunStore["replaceRun"]>) => wrap(s.replaceRun(...args)),
    });
  };
  return { store: wrap(base), calls: () => n, reset: () => { n = 0; } };
};

test("commit blockless check uses store.blockAt instead of scanning store.runs()", () => {
  const seed = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hello"));
  const { store, calls, reset } = wrapRunsCount(seed.store);
  const loop = createTxnLoop({ ...seed, store }, { peer: "u" });
  reset(); // ignore construction's observeDoc + highClock warmup

  const d = loop.getDoc();
  loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(d, 2, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
  expect(calls()).toBe(0);
  expect(materialize(loop.getDoc())).toBe(" h!ello");
});

test("initial empty-doc repair is not an undo step", () => {
  const loop = createTxnLoop(createDoc(sumTree([])), { peer: "u" });
  expect(loop.getDoc().store.blockAt(positionCount(loop.getDoc()))).not.toBeNull();
  expect(loop.getHistory().log).toHaveLength(0);
  expect(loop.undoRedo("undo")).toBe(false);
  expect(loop.getDoc().store.blockAt(positionCount(loop.getDoc()))).not.toBeNull();
});

test("undoing the last live block repairs the doc without looping on undo or breaking redo", () => {
  const seed = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "a"));
  const loop = createTxnLoop(seed, { peer: "u" });
  const seen: { origin: string; commitOrigin: string }[] = [];
  loop.onCommit((t: Transaction, meta) => seen.push({ origin: t.meta.origin, commitOrigin: meta.origin }));

  // Peer tombstones the only original block.
  const peerDelete = tx(
    { origin: "peer", peer: "p" },
    spliceAt(loop.getDoc(), 0, positionCount(loop.getDoc()), undefined, undefined, undefined, pid("p", 50)),
  );
  loop.applyExternal(peerDelete, {});

  // Local user inserts a block with text.
  const [mId, tId] = loop.alloc.alloc(2);
  loop.commit(
    tx({ origin: "user", peer: "u" }, spliceAt(loop.getDoc(), 0, 0, [marker(mId!, "paragraph"), text(tId!, "mine")])),
    "edit",
  );
  loop.drainCommits();
  seen.length = 0;

  // Undo removes the local block; repairBlockless restores a live empty block and queues it.
  expect(loop.undoRedo("undo")).toBe(true);
  loop.drainCommits();
  expect(loop.getDoc().store.blockAt(positionCount(loop.getDoc()))).not.toBeNull();
  expect(seen.map((s) => s.origin)).toEqual(["invert(user)", "repair-empty-doc"]);

  // A second undo is a clean no-op (does NOT undo the repair and loop).
  expect(loop.undoRedo("undo")).toBe(false);

  // Redo still restores the user's undone block.
  expect(loop.undoRedo("redo")).toBe(true);
  expect(materialize(loop.getDoc())).toContain("mine");
});
