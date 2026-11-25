// Task 4 (island-op-undo-barrier): the CROSS-CUTTING group-undo gates over already-built
// machinery (Task 2's general invertChange dispatch + barrier lift; Task 3's comment-thread
// invertChange). These are characterization gates, not new behavior — pins 8 and 9 of
// docs/superpowers/specs/2026-07-24-island-op-undo-barrier-design.md.
//
// Pin 8 (composite group-undo) is the headline: table (a grow-only-set + LWW liveness
// register family) and comment-thread (a plain LWW register family) are two INDEPENDENT
// register shapes. This file proves BOTH invert through the SAME `invert`/History engine in
// ONE undo walk, in the SAME doc, in the SAME transaction — the sentence the branch's verdict
// earns. `@zettel/test-islands` now registers all THREE built-in island types (table, figure,
// comment-thread — see its `registerBuiltinIslandsForTest`), so this file can build a doc
// mixing a table island and a comment-thread island without importing `@zettel/view-dom`
// directly (that shielding is test-islands' whole reason to exist).
import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text } from "./fixtures.js";
import { materialize, positionCount, type Doc } from "./doc.js";
import { spliceAt } from "./ops.js";
import { tx, apply, invert } from "./transaction.js";
import { addMark, attributesAt } from "./marks.js";
import { emptyHistory, commit, undo, redo } from "./history.js";
import {
  registerBuiltinIslandsForTest, tableIsland, removeRow, reviveRow, isRowDead,
  commentThreadIsland, setResolved, type CommentProps,
} from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";

registerBuiltinIslandsForTest();

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found");
  return isl;
};
const findThread = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "comment-thread");
  if (!isl) throw new Error("no comment-thread island found");
  return isl;
};
const resolvedOf = (d: Doc): boolean | undefined => (findThread(d).props as CommentProps).resolved;

// ── Pin 8: composite group-undo — table remove + comment setResolved, ONE tx, ONE inverse ──

const TABLE = pid("t", 0);
const ROW = pid("row", 0);
const THREAD = pid("c", 0);

test("composite group-undo (pin 8): ONE tx batch with a table removeRow AND a comment setResolved inverts to a SINGLE inverse tx restoring BOTH", () => {
  const before: Doc = doc(tableIsland(TABLE, [ROW], []), commentThreadIsland(THREAD, doc()));
  expect(isRowDead(findTable(before), ROW)).toBe(false);
  expect(resolvedOf(before)).toBeUndefined();

  // ONE transaction batch, both register families touched together.
  const t = tx(
    { origin: "test", agent: "a" },
    removeRow(TABLE, ROW, pid("a", 1)),
    setResolved(THREAD, pid("a", 2), true),
  );
  const after = apply(before, t);
  expect(isRowDead(findTable(after), ROW)).toBe(true);
  expect(resolvedOf(after)).toBe(true);

  const inv = invert(t, before);
  expect(inv.barrier).toBe(false); // neither register family is a barrier any more (ADR 016)
  if (inv.barrier) throw new Error("unreachable");

  // ONE inverse tx, carrying BOTH halves — not two separate corrections.
  expect(inv.tx.ops.length).toBe(2);
  expect(inv.tx.ops.every((op) => op.op === "island")).toBe(true);

  const restored = apply(after, inv.tx);
  expect(isRowDead(findTable(restored), ROW)).toBe(false); // table half restored
  expect(resolvedOf(restored)).toBe(false); // comment half restored to before's effective (absent -> default false) verdict
});

test("composite group-undo (pin 8) via History: undo reverts BOTH halves in one walk step, redo reapplies BOTH", () => {
  let d: Doc = doc(tableIsland(TABLE, [ROW], []), commentThreadIsland(THREAD, doc()));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;

  const t = tx(
    { origin: "test", agent: "a" },
    removeRow(TABLE, ROW, pid("a", 1)),
    setResolved(THREAD, pid("a", 2), true),
  );
  d = apply(d, t);
  h = commit(h, t, before);
  expect(isRowDead(findTable(d), ROW)).toBe(true);
  expect(resolvedOf(d)).toBe(true);

  // ONE undo call reverts BOTH register families at once — a single walk step, not two.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(isRowDead(findTable(d), ROW)).toBe(false);
  expect(resolvedOf(d)).toBe(false);

  // ONE redo call reapplies BOTH.
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(isRowDead(findTable(d), ROW)).toBe(true);
  expect(resolvedOf(d)).toBe(true);
});

// A second composite scenario: the pre-op values are non-default (the row already dead from a
// PRIOR transaction; the thread already resolved from a PRIOR transaction), so the composite
// undo must restore each half to its OWN true prior value, not a naive "flip"/default — the
// same base-diff discipline island-invert.test.ts and invert.test.ts each pin individually,
// now exercised TOGETHER in one batch.
test("composite group-undo (pin 8): each half restores to its OWN prior (non-default) value, not a naive flip", () => {
  const seedBase: Doc = doc(tableIsland(TABLE, [ROW], []), commentThreadIsland(THREAD, doc()));
  // Seed agent "0" sorts BELOW "a" (pidCompare is agent-first, ADR 012), so every
  // subsequent "a"-authored register write below is GUARANTEED to dominate the seed's,
  // regardless of counter — this test is about base-diff restoring the correct PRIOR
  // value, not about the separate (already-characterized) cross-agent agent-sort race.
  const seed = tx(
    { origin: "seed", agent: "0" },
    removeRow(TABLE, ROW, pid("0", 1)), // row starts dead
    setResolved(THREAD, pid("0", 2), true), // thread starts resolved
  );
  let d: Doc = apply(seedBase, seed);
  let h = commit(emptyHistory("a"), seed, seedBase);
  const alloc = createAllocator("a", 1_000_000);
  expect(isRowDead(findTable(d), ROW)).toBe(true);
  expect(resolvedOf(d)).toBe(true);

  // A composite batch that REVIVES the row and UNRESOLVES the thread — the opposite direction.
  const before = d;
  const t = tx(
    { origin: "test", agent: "a" },
    reviveRow(TABLE, ROW, pid("a", 10)),
    setResolved(THREAD, pid("a", 11), false),
  );
  d = apply(d, t);
  h = commit(h, t, before);
  expect(isRowDead(findTable(d), ROW)).toBe(false);
  expect(resolvedOf(d)).toBe(false);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(isRowDead(findTable(d), ROW)).toBe(true); // restored to the seed's dead verdict, not "revived"
  expect(resolvedOf(d)).toBe(true); // restored to the seed's resolved verdict, not "unresolved"

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(isRowDead(findTable(d), ROW)).toBe(false);
  expect(resolvedOf(d)).toBe(false);
});

// ── Pin 9: interleaved group-undo — island ops mixed with text/mark ops, same AND adjacent txs ──

// A composite fingerprint over everything this scenario can change: materialized text, every
// offset's mark attrs, the table row's liveness, and the thread's resolved verdict. Plain
// string equality on this catches ANY divergence — text, marks, OR either island's register
// state — so "each undo/redo step exact" is one assertion per step, not four.
//
// `resolved` is normalized with `?? false`: the comment register, once written, can never
// restore to a literally-absent key (invertCommentChange's documented `?? false` default —
// see packages/island-comment/src/index.ts and its invert.test.ts) — so a walk that undoes
// ALL THE WAY back past the thread's first-ever write lands on an EXPLICIT `resolved: false`
// register entry, not the pristine doc's true-absent state. Both are the same EFFECTIVE
// reading (unresolved); normalizing here asserts that effective-state invariant (what this
// property is actually about) rather than an internal-representation identity the register
// model was never designed to preserve across many undo hops (isRowDead's table-liveness
// register has the identical "no-such-key = default" shape and needs no normalization only
// because ALL fixture rows here start pre-seeded into the register-free "alive by default"
// case throughout — i.e. by construction, not by a different rule).
const snap = (d: Doc): string => {
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return JSON.stringify({
    text: materialize(d),
    attrs,
    rowDead: isRowDead(findTable(d), ROW),
    resolved: resolvedOf(d) ?? false,
  });
};

test("interleaved group-undo (pin 9): island ops mixed with text/mark ops, in the SAME and ADJACENT transactions, undo/redo exact at every step", () => {
  let d: Doc = doc(text(pid("base", 0), "ab"), tableIsland(TABLE, [ROW], []), commentThreadIsland(THREAD, doc()));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const snapshots: Doc[] = [d]; // snapshots[0] = base, before any of the units below

  // Unit 1: a plain text edit (no island involved) — insert "X" at the start.
  {
    const before = d;
    const t = tx({ origin: "test", agent: "a" }, spliceAt(d, 0, 0, [text(pid("a", 1), "X")]));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(materialize(d)).toBe("Xab￼￼");

  // Unit 2: an island op ALONE — removeRow (table half of the composite pair, on its own).
  {
    const before = d;
    const t = tx({ origin: "test", agent: "a" }, removeRow(TABLE, ROW, pid("a", 2)));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(isRowDead(findTable(d), ROW)).toBe(true);

  // Unit 3: a mark op ALONE — bold over the "X" inserted in unit 1.
  {
    const before = d;
    const t = tx({ origin: "test", agent: "a" }, addMark(d, 0, 1, "bold", pid("a", 3), true));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(attributesAt(d, 0)["bold"]).toBe(true);

  // Unit 4: an island op ALONE — setResolved (comment half, on its own).
  {
    const before = d;
    const t = tx({ origin: "test", agent: "a" }, setResolved(THREAD, pid("a", 4), true));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(resolvedOf(d)).toBe(true);

  // Unit 5: island op AND text op TOGETHER in the SAME transaction — a text insert at the end,
  // plus toggling the comment back to unresolved, in ONE batch.
  {
    const before = d;
    const t = tx(
      { origin: "test", agent: "a" },
      spliceAt(d, positionCount(d), 0, [text(pid("a", 5), "Y")]),
      setResolved(THREAD, pid("a", 6), false),
    );
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(materialize(d)).toBe("Xab￼￼Y");
  expect(resolvedOf(d)).toBe(false);

  const k = snapshots.length - 1; // 5 committed units

  // Undo k times: each step must land EXACTLY on the prior snapshot — text, marks, AND both
  // island register families all correct simultaneously — not just "the doc looks plausible".
  const walkStates: Doc[] = [d];
  for (let i = 0; i < k; i++) {
    ({ doc: d, history: h } = undo(h, d, alloc, 0));
    walkStates.push(d);
  }
  for (let i = 0; i <= k; i++) expect(snap(walkStates[i]!)).toBe(snap(snapshots[k - i]!));

  // Strict monotonicity: every unit here is a real, visible change, so no two consecutive
  // undo steps may coincide (would indicate a step silently no-op'd, e.g. an island op
  // reverting to "barrier" mid-walk instead of composing).
  for (let i = 1; i <= k; i++) expect(snap(walkStates[i]!)).not.toBe(snap(walkStates[i - 1]!));

  // Redo k times: walks symmetrically back to the final state.
  let rd = walkStates[k]!, rh = h;
  const redoStates: Doc[] = [rd];
  for (let j = 0; j < k; j++) {
    ({ doc: rd, history: rh } = redo(rh, rd, alloc, 0));
    redoStates.push(rd);
  }
  for (let j = 0; j <= k; j++) expect(snap(redoStates[j]!)).toBe(snap(walkStates[k - j]!));
  expect(snap(redoStates[k]!)).toBe(snap(walkStates[0]!)); // full redo restores the original final doc exactly
});
