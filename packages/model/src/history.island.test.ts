// The CROSS-CUTTING group-undo gates over the general invertChange dispatch. These are
// characterization gates, not new behavior — pins 8 and 9 of
// docs/superpowers/specs/2026-07-24-island-op-undo-barrier-design.md.
//
// Pin 8 (composite group-undo) is the headline: a table row (a splice into the island's `rows`
// slot, decided by core's liveness register) and the test probe (an island op on a plain LWW
// register) are two INDEPENDENT register shapes. This file proves BOTH invert through the SAME
// `invert`/History engine in ONE undo walk, in the SAME doc, in the SAME transaction.
// `@zettel/test-islands` registers the probe (see its `registerBuiltinIslandsForTest`), so this
// file can build a doc mixing a table island and a probe island without importing
// `@zettel/view-dom` directly (that shielding is test-islands' whole reason to exist).
import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text, marker, island } from "./fixtures.js";
import { docAtPath } from "./islands.js";
import { materialize, positionCount, type Doc } from "./doc.js";
import { spliceAt } from "./ops.js";
import { tx, apply, invert } from "./transaction.js";
import { addMark, attributesAt } from "./marks.js";
import { emptyHistory, commit, undo, redo } from "./history.js";
import {
  registerBuiltinIslandsForTest, tableIsland, removeRow,
  probeIsland, setFlag, PROBE_TYPE, type ProbeProps,
} from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";
import type { PositionId } from "./ids.js";
import { liveBlockIds } from "./whole-record.js";

registerBuiltinIslandsForTest();

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found");
  return isl;
};
const rowRemoved = (table: IslandRun, row: PositionId): boolean =>
  !liveBlockIds(table.slots["rows"]!).some((id) => id.peer === row.peer && id.counter === row.counter);
const findProbe = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === PROBE_TYPE);
  if (!isl) throw new Error("no probe island found");
  return isl;
};
const flagOf = (d: Doc): boolean | undefined => (findProbe(d).props as ProbeProps).flag;

// ── Pin 8: composite group-undo — table row removal + probe setFlag, ONE tx, ONE inverse ──

const TABLE = pid("t", 0);
const ROW = pid("row", 0);
const PROBE = pid("c", 0);

test("composite group-undo (pin 8): ONE tx batch with a row-removing splice in the table's rows slot AND a probe setFlag inverts to a SINGLE inverse tx restoring BOTH", () => {
  const before: Doc = doc(tableIsland(TABLE, [ROW], []), probeIsland(PROBE, doc()));
  expect(rowRemoved(findTable(before), ROW)).toBe(false);
  expect(flagOf(before)).toBeUndefined();

  // ONE transaction batch, both register families touched together.
  const t = tx(
    { origin: "test", peer: "a" },
    removeRow(TABLE, ROW, pid("a", 1)),
    setFlag(PROBE, pid("a", 2), true),
  );
  const after = apply(before, t);
  expect(rowRemoved(findTable(after), ROW)).toBe(true);
  expect(flagOf(after)).toBe(true);

  const inv = invert(t, before);
  expect(inv.barrier).toBe(false); // neither register family is a barrier any more
  if (inv.barrier) throw new Error("unreachable");

  // ONE inverse tx, carrying BOTH halves — not two separate corrections.
  expect(inv.tx.ops.map((op) => op.op).sort()).toEqual(["island", "splice"]);

  const restored = apply(after, inv.tx);
  expect(rowRemoved(findTable(restored), ROW)).toBe(false); // table half restored
  expect(flagOf(restored)).toBe(false); // probe half restored to before's effective (absent -> default false) verdict
});

test("composite group-undo (pin 8) via History: undo reverts BOTH halves in one walk step, redo reapplies BOTH", () => {
  let d: Doc = doc(tableIsland(TABLE, [ROW], []), probeIsland(PROBE, doc()));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;

  const t = tx(
    { origin: "test", peer: "a" },
    removeRow(TABLE, ROW, pid("a", 1)),
    setFlag(PROBE, pid("a", 2), true),
  );
  d = apply(d, t);
  h = commit(h, t, before);
  expect(rowRemoved(findTable(d), ROW)).toBe(true);
  expect(flagOf(d)).toBe(true);

  // ONE undo call reverts BOTH register families at once — a single walk step, not two.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(rowRemoved(findTable(d), ROW)).toBe(false);
  expect(flagOf(d)).toBe(false);

  // ONE redo call reapplies BOTH.
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(rowRemoved(findTable(d), ROW)).toBe(true);
  expect(flagOf(d)).toBe(true);
});

// A second composite scenario: the pre-op values are non-default (the row already dead from a
// PRIOR transaction; the flag already set from a PRIOR transaction), so the composite
// undo must restore each half to its OWN true prior value, not a naive "flip"/default — the
// same base-diff discipline island-invert.test.ts pins for a single island op,
// now exercised TOGETHER in one batch.
test("composite group-undo (pin 8): each half restores to its OWN prior (non-default) value, not a naive flip", () => {
  const seedBase: Doc = doc(tableIsland(TABLE, [ROW], []), probeIsland(PROBE, doc()));
  // Seed peer "0" sorts BELOW "a" (pidCompare is peer-first), so every
  // subsequent "a"-authored register write below is GUARANTEED to dominate the seed's,
  // regardless of counter — this test is about base-diff restoring the correct PRIOR
  // value, not about the separate (already-characterized) cross-peer peer-sort race.
  const seed = tx(
    { origin: "seed", peer: "0" },
    removeRow(TABLE, ROW, pid("0", 1)), // row starts dead
    setFlag(PROBE, pid("0", 2), true), // probe starts flagged
  );
  let d: Doc = apply(seedBase, seed);
  let h = commit(emptyHistory("a"), seed, seedBase);
  const alloc = createAllocator("a", 1_000_000);
  expect(rowRemoved(findTable(d), ROW)).toBe(true);
  expect(flagOf(d)).toBe(true);

  // A composite batch that REVIVES the row and CLEARS the flag — the opposite direction.
  const before = d;
  const t = tx(
    { origin: "test", peer: "a" },
    { op: "splice", deleteIds: [], reviveIds: [ROW], livenessId: pid("a", 10), path: [{ islandId: TABLE, slotId: "rows" }] },
    setFlag(PROBE, pid("a", 11), false),
  );
  d = apply(d, t);
  h = commit(h, t, before);
  expect(rowRemoved(findTable(d), ROW)).toBe(false);
  expect(flagOf(d)).toBe(false);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(rowRemoved(findTable(d), ROW)).toBe(true); // restored to the seed's dead verdict, not "revived"
  expect(flagOf(d)).toBe(true); // restored to the seed's flagged verdict, not "cleared"

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(rowRemoved(findTable(d), ROW)).toBe(false);
  expect(flagOf(d)).toBe(false);
});

test("undo of a transaction that inserts an island and marks inside its slot removes the island and does not throw", () => {
  const islandId = pid("i", 0);
  const slotDoc: Doc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "ab"));
  const path = [{ islandId, slotId: "body" }];
  const before: Doc = doc();
  const t = tx(
    { origin: "test", peer: "a" },
    { op: "splice", deleteIds: [], insert: { after: "doc-start", content: [island(islandId, "figure", {}, { body: slotDoc })] } },
    { ...addMark(slotDoc, 1, 3, "bold", pid("a", 1), true), path },
  );
  let d = apply(before, t);
  let h = commit(emptyHistory("a"), t, before);
  const alloc = createAllocator("a", 1_000_000);
  const liveIsland = (x: Doc): boolean => [...x.store.runs()].some((r) => r.kind === "island" && !r.deleted);
  expect(liveIsland(d)).toBe(true);
  expect(attributesAt(docAtPath(d, path), 1)["bold"]).toBe(true);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(liveIsland(d)).toBe(false);

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(liveIsland(d)).toBe(true);
  expect(attributesAt(docAtPath(d, path), 1)["bold"]).toBe(true);
});

// ── Pin 9: interleaved group-undo — island ops mixed with text/mark ops, same AND adjacent txs ──

// A composite fingerprint over everything this scenario can change: materialized text, every
// offset's mark attrs, the table row's liveness, and the probe's flag verdict. Plain
// string equality on this catches ANY divergence — text, marks, OR either island's register
// state — so "each undo/redo step exact" is one assertion per step, not four.
//
// `flag` is normalized with `?? false`: the probe register, once written, can never
// restore to a literally-absent key (the probe's invertChange restores `flag ?? false`) — so a
// walk that undoes ALL THE WAY back past the probe's first-ever write lands on an EXPLICIT
// `flag: false` register entry, not the pristine doc's true-absent state. Both are the same
// EFFECTIVE reading (unset); normalizing here asserts that effective-state invariant (what this
// property is actually about) rather than an internal-representation identity the register
// model was never designed to preserve across many undo hops.
const snap = (d: Doc): string => {
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return JSON.stringify({
    text: materialize(d),
    attrs,
    rowDead: rowRemoved(findTable(d), ROW),
    flag: flagOf(d) ?? false,
  });
};

test("interleaved group-undo (pin 9): a table row splice and probe island ops mixed with text/mark ops, in the SAME and ADJACENT transactions, undo/redo exact at every step", () => {
  let d: Doc = doc(text(pid("base", 0), "ab"), tableIsland(TABLE, [ROW], []), probeIsland(PROBE, doc()));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const snapshots: Doc[] = [d]; // snapshots[0] = base, before any of the units below

  // Unit 1: a plain text edit (no island involved) — insert "X" at the start.
  {
    const before = d;
    const t = tx({ origin: "test", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 1), "X")]));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(materialize(d)).toBe("Xab￼￼");

  // Unit 2: a splice into the table's rows slot ALONE — removeRow (table half of the composite pair, on its own).
  {
    const before = d;
    const t = tx({ origin: "test", peer: "a" }, removeRow(TABLE, ROW, pid("a", 2)));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(rowRemoved(findTable(d), ROW)).toBe(true);

  // Unit 3: a mark op ALONE — bold over the "X" inserted in unit 1.
  {
    const before = d;
    const t = tx({ origin: "test", peer: "a" }, addMark(d, 0, 1, "bold", pid("a", 3), true));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(attributesAt(d, 0)["bold"]).toBe(true);

  // Unit 4: an island op ALONE — setFlag (probe half, on its own).
  {
    const before = d;
    const t = tx({ origin: "test", peer: "a" }, setFlag(PROBE, pid("a", 4), true));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(flagOf(d)).toBe(true);

  // Unit 5: island op AND text op TOGETHER in the SAME transaction — a text insert at the end,
  // plus clearing the flag, in ONE batch.
  {
    const before = d;
    const t = tx(
      { origin: "test", peer: "a" },
      spliceAt(d, positionCount(d), 0, [text(pid("a", 5), "Y")]),
      setFlag(PROBE, pid("a", 6), false),
    );
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(materialize(d)).toBe("Xab￼￼Y");
  expect(flagOf(d)).toBe(false);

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
