// The generality proof (ADR 016 / island-op-undo-barrier Task 3): comment-thread's
// `invertChange` inverts the SAME `resolved` LWW register table's `invertTableChange`
// restores liveness registers through — via the identical `invert` dispatch
// (transaction.ts's `getIslandModel(type).invertChange`, no per-type branch). This file
// exercises comment-thread ALONE — zero table involvement — so together with Task 2's
// grep-gate (transaction.ts names no island TYPE literal) it proves the invert facet is
// general, not table-shaped.
import { test, expect, beforeAll } from "vitest";
import { doc, pid, createAllocator, tx, apply, invert, getIslandModel, emptyHistory, commit, undo, redo } from "@zettel/model";
import type { IslandRun, Doc, Transaction } from "@zettel/model";
import { commentThreadIsland, setResolved, registerCommentIsland, react, setProposal, type CommentProps } from "./index.js";

beforeAll(() => registerCommentIsland());

const THREAD = pid("c", 0);

const findThread = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "comment-thread");
  if (!isl) throw new Error("no comment-thread island found");
  return isl;
};
const resolvedOf = (d: Doc): boolean | undefined => (findThread(d).props as CommentProps).resolved;

test("a transaction with a single setResolved is no longer a barrier", () => {
  const d = doc(commentThreadIsland(THREAD, doc()));
  const t = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 1), true));
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
});

// `before` never wrote the register (resolved is absent — a fresh thread is unresolved),
// so the LWW register's "restore before's value" is `false` (its defined default, `??
// false` — a register write can't reproduce a literal absent key, same as table's
// liveness register never reverts to "no entry"; see invertCommentChange's comment).
test("setResolved -> invert -> apply restores resolved to before's (absent -> default false) value", () => {
  const before = doc(commentThreadIsland(THREAD, doc()));
  expect(resolvedOf(before)).toBeUndefined();

  const t = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 1), true));
  const after = apply(before, t);
  expect(resolvedOf(after)).toBe(true);

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(resolvedOf(restored)).toBe(false); // restored to before's effective (default) verdict
});

test("setResolved(false) -> setResolved(true) -> invert -> apply restores resolved to false (the prior value)", () => {
  const base = doc(commentThreadIsland(THREAD, doc()));
  const firstResolve = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 1), false));
  const before = apply(base, firstResolve);
  expect(resolvedOf(before)).toBe(false);

  const t = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 2), true));
  const after = apply(before, t);
  expect(resolvedOf(after)).toBe(true);

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(resolvedOf(restored)).toBe(false); // before's own verdict, not a naive flip-to-unresolved
});

// A redundant setResolved (same value as before) must invert to a no-visible-change
// restore — base-diff reads `island`'s (the pre-op) OWN verdict, which already equals the
// op's value. Mirrors island-table's redundant-remove regression test.
test("a redundant setResolved (same value) inverts to a no-visible-change restore", () => {
  const base = doc(commentThreadIsland(THREAD, doc()));
  const firstResolve = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 1), true));
  const before = apply(base, firstResolve);
  expect(resolvedOf(before)).toBe(true);

  const redundant = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 2), true));
  const after = apply(before, redundant);
  expect(resolvedOf(after)).toBe(true);

  const inv = invert(redundant, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(resolvedOf(restored)).toBe(true); // still resolved — before's own verdict
});

// The inverse must be PRODUCED BY THE FACET (invertChange), not some core fallback —
// pins that the dispatch actually reached comment-thread's registered facet.
test("the inverse is produced by comment-thread's registered invertChange facet", () => {
  const facet = getIslandModel("comment-thread")!;
  expect(typeof facet.invertChange).toBe("function");

  const before = doc(commentThreadIsland(THREAD, doc()));
  const alloc = createAllocator("a", 1_000_000);
  const change = { kind: "setResolved", id: pid("a", 1), value: true };
  const invChange = facet.invertChange!(findThread(before), change, alloc);
  expect(invChange).toEqual({ kind: "setResolved", id: expect.anything(), value: false });
});

// Undo -> redo round-trips exactly through History (the real entry point), driving the
// SAME invert() dispatch used above — WITHOUT touching any table code.
test("undo -> redo round-trips a setResolved exactly via History", () => {
  let d: Doc = doc(commentThreadIsland(THREAD, doc()));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;

  const t = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 1), true));
  d = apply(d, t);
  h = commit(h, t, before);
  expect(resolvedOf(d)).toBe(true);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(resolvedOf(d)).toBe(false); // restored to before's effective (default) verdict

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(resolvedOf(d)).toBe(true); // re-resolved
});

const proposalStatusOf = (d: Doc): string | undefined => (findThread(d).props as CommentProps).proposal?.status;

test("setProposal -> invert -> apply restores the prior status (open), with a fresh op id", () => {
  const open = { status: "open" as const, removes: [{ id: pid("julian", 5), length: 3 }], inserts: [{ id: pid("bot", 10), length: 4 }] };
  const before = doc(commentThreadIsland(THREAD, doc(), { proposal: open }));
  expect(proposalStatusOf(before)).toBe("open");

  const t = tx({ origin: "test", agent: "a" }, setProposal(THREAD, pid("a", 1), "accepted"));
  const after = apply(before, t);
  expect(proposalStatusOf(after)).toBe("accepted");

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const change = inv.tx.ops.find((op) => op.op === "island");
  expect(change && change.op === "island" ? change.change : null).toMatchObject({ kind: "setProposal", status: "open" });
  expect(change && change.op === "island" ? (change.change as { id: unknown }).id : null).not.toEqual(pid("a", 1)); // fresh, never the original
  const restored = apply(after, inv.tx);
  expect(proposalStatusOf(restored)).toBe("open");
  expect((findThread(restored).props as CommentProps).proposal!.removes).toEqual(open.removes); // the ranges never move
});

test("G1: scope survives every change kind and every inverse", () => {
  const SCOPED = pid("s", 0);
  const scopeOf = (d: Doc): unknown => {
    const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.id.agent === "s");
    return (isl!.props as CommentProps).scope;
  };
  const base = doc(commentThreadIsland(SCOPED, doc(), { scope: "record" }));
  const changes = [
    setResolved(SCOPED, pid("a", 1), true),
    react(SCOPED, pid("a", 2), SCOPED, "👍", true),
    setProposal(SCOPED, pid("a", 3), "accepted"), // identity on a non-proposal; scope must still ride through
  ];
  for (const change of changes) {
    const t = tx({ origin: "test", agent: "a" }, change);
    const after = apply(base, t);
    expect(scopeOf(after), `after ${JSON.stringify(change)}`).toBe("record");
    const inv = invert(t, base, createAllocator("a", 100));
    expect(inv.barrier).toBe(false);
    const back = apply(after, (inv as { tx: Transaction }).tx);
    expect(scopeOf(back), `after inverting ${JSON.stringify(change)}`).toBe("record");
  }
});
