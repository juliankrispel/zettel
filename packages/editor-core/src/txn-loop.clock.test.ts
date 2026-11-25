// The txn-loop is one of the two engines allowed to CHOOSE a Lamport clock (causal-clock Task 7).
// Every local transaction -- edit, dispatch, undo, redo -- is stamped one past the document's
// high-water mark (`highClock`), so a local write outranks every stamp the user has already seen,
// whoever wrote it and whatever their name sorts as.
import { describe, expect, test } from "vitest";
import {
  doc, marker, text, pid, tx, apply, spliceAt, addMark, attributesAt, materialize, isDeleted,
  highClock, type Doc, type Transaction,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

const seed = (): Doc => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello world"));

// Records every committed transaction the loop hands its listeners, in order.
const listen = (loop: ReturnType<typeof createTxnLoop>): Transaction[] => {
  const seen: Transaction[] = [];
  loop.onCommit((t) => seen.push(t));
  return seen;
};

// A clockless local insert of "!" at `offset`, built the way the view builds one.
const insertBang = (loop: ReturnType<typeof createTxnLoop>, offset: number): Transaction =>
  tx({ origin: "user", agent: loop.alloc.agent }, spliceAt(loop.getDoc(), offset, 0, [text(loop.alloc.alloc(1)[0]!, "!")]));

// A peer's bold over "hello" at `clock`. A mark op's id is a stamp, so the clock lands in the
// document's high-water mark however the document is read (a bare insert carries no register,
// so a cold `highClock` walk would not see its clock).
const peerBold = (d: Doc, clock: number): Transaction =>
  tx({ origin: "peer", agent: "peer", clock }, addMark(d, 1, 6, "bold", pid("peer", 0), true));

describe("txn-loop chooses the clock", () => {
  test("each local commit is stamped one past the document's clock", () => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    const seen = listen(loop);
    expect(loop.nextClock()).toBe(1);
    loop.commit(insertBang(loop, 1), "edit");
    expect(loop.nextClock()).toBe(2);
    loop.commit(insertBang(loop, 1), "edit");
    loop.drainCommits();
    expect(seen.map((t) => t.meta.clock)).toEqual([1, 2]);
    expect(highClock(loop.getDoc())).toBe(2);
    // Apply, history and listeners all see the SAME stamped object.
    const log = loop.getHistory().log;
    expect(log[log.length - 1]!.tx).toBe(seen[1]);
  });

  test("after applyExternal at clock 10 the next local commit is 11", () => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    const seen = listen(loop);
    loop.applyExternal(peerBold(loop.getDoc(), 10), {});
    expect(loop.nextClock()).toBe(11);
    loop.commit(insertBang(loop, 1), "edit");
    loop.drainCommits();
    expect(seen.map((t) => t.meta.clock)).toEqual([11]);
  });

  test("an insert-only peer transaction at clock 10 still puts the next local commit at 11", () => {
    // An insert leaves no stamp a cold walk of the document could find; the clock reaches the
    // high-water mark only because the loop's document lineage is memoized from construction.
    const loop = createTxnLoop(seed(), { agent: "user" });
    const seen = listen(loop);
    const peer = tx({ origin: "peer", agent: "peer", clock: 10 }, spliceAt(loop.getDoc(), 1, 0, [text(pid("peer", 0), "P")]));
    loop.applyExternal(peer, {});
    loop.commit(insertBang(loop, 1), "edit");
    loop.drainCommits();
    expect(seen.map((t) => t.meta.clock)).toEqual([11]);
  });

  test("after setDoc to a document whose highClock is 20 the next local commit is 21", () => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    const seen = listen(loop);
    const base = seed();
    const derived = apply(base, peerBold(base, 20));
    expect(highClock(derived)).toBe(20);
    loop.setDoc(derived);
    expect(loop.nextClock()).toBe(21);
    loop.commit(insertBang(loop, 1), "edit");
    loop.drainCommits();
    expect(seen.map((t) => t.meta.clock)).toEqual([21]);
  });

  test("a local delete lands over a higher-named peer's stamp received earlier", () => {
    // "user" sorts below "zz-peer", so by name alone the local delete would lose. The peer's
    // revive put a clock-5 stamp on the position's liveness register; the local delete is stamped
    // 6, and the clock decides.
    const loop = createTxnLoop(seed(), { agent: "user" });
    const P = pid("seed", 1); // the "h" of "hello world"
    const revive: Transaction = {
      meta: { origin: "peer", agent: "zz-peer", clock: 5 },
      ops: [{ op: "splice", deleteIds: [], reviveIds: [P], livenessId: pid("zz-peer", 0) }],
    };
    loop.applyExternal(revive, {});
    expect(isDeleted(loop.getDoc(), P)).toBe(false);
    const d = loop.getDoc();
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(d, 1, 1, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");
    expect(isDeleted(loop.getDoc(), P)).toBe(true);
    expect(materialize(loop.getDoc())).toBe(" ello world");
  });

  test("undo is stamped past everything applied since the edit", () => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    const seen = listen(loop);
    loop.commit(insertBang(loop, 1), "edit"); // clock 1
    loop.applyExternal(peerBold(loop.getDoc(), 7), {});
    expect(loop.undoRedo("undo")).toBe(true);
    expect(loop.undoRedo("redo")).toBe(true);
    loop.drainCommits();
    expect(seen.map((t) => t.meta.clock)).toEqual([1, 8, 9]);
    expect(materialize(loop.getDoc())).toContain("!");
  });

  test("bold, delete, undo: the text returns bold and the undo adds no mark ops", () => {
    // Asserts that undoing a delete of bolded text, with every step clocked by the loop, revives
    // exactly the deleted span, that the revived span reads bold again through the original bold
    // mark (the text after it stays unbolded), and that the undo adds no mark op to do so.
    const loop = createTxnLoop(seed(), { agent: "user" });
    const bold = addMark(loop.getDoc(), 1, 6, "bold", loop.alloc.alloc(1)[0]!, true);
    loop.commit(tx({ origin: "user", agent: "user" }, bold), "edit");
    expect(attributesAt(loop.getDoc(), 2).bold).toBe(true);
    const markOpsBeforeDelete = loop.getDoc().markOps.length;

    const d = loop.getDoc();
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(d, 1, 5, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");
    expect(materialize(loop.getDoc())).toBe("  world");

    expect(loop.undoRedo("undo")).toBe(true);
    expect(materialize(loop.getDoc())).toBe(" hello world");
    for (let off = 1; off < 6; off++) expect(attributesAt(loop.getDoc(), off).bold).toBe(true);
    expect(attributesAt(loop.getDoc(), 7).bold).toBeUndefined();
    expect(loop.getDoc().markOps.length).toBe(markOpsBeforeDelete);
  });
});

describe("txn-loop under an invalid peer clock", () => {
  const P = pid("seed", 1);
  const peerRevive = (clock: number): Transaction => ({
    meta: { origin: "peer", agent: "zz-peer", clock },
    ops: [{ op: "splice", deleteIds: [], reviveIds: [P], livenessId: pid("zz-peer", 0) }],
  });
  const localDelete = (loop: ReturnType<typeof createTxnLoop>): void =>
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(loop.getDoc(), 1, 1, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");

  test.each([2 ** 53, Infinity, NaN, -4, 1.5])("a peer clock of %s reads as 0, so the next local write still advances and lands", (bad) => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    loop.applyExternal(peerRevive(bad), {});
    expect(loop.nextClock()).toBe(1);
    localDelete(loop);
    expect(isDeleted(loop.getDoc(), P)).toBe(true);
    expect(loop.nextClock()).toBe(2);
  });

  test("known limit: a peer stamp at MAX_SAFE_INTEGER leaves no clock above it, so name order decides", () => {
    const loop = createTxnLoop(seed(), { agent: "user" });
    loop.applyExternal(peerRevive(Number.MAX_SAFE_INTEGER), {});
    expect(highClock(loop.getDoc())).toBe(Number.MAX_SAFE_INTEGER);
    // One above is not a safe integer: the commit's clock reads as 0, and "user" loses to "zz-peer".
    localDelete(loop);
    expect(isDeleted(loop.getDoc(), P)).toBe(false);
    expect(highClock(loop.getDoc())).toBe(Number.MAX_SAFE_INTEGER);
  });
});
