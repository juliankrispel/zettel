// The CROSS-CUTTING group-undo gates for islands (pins 8 and 9 of the 2026-07-24 island-op undo
// design spec, carried onto the two kinds of change that remain).
//
// Pin 8 (composite group-undo) is the headline: a table row (a splice into the island's `rows`
// slot, decided by core's liveness register) and the test probe's flag (an attribute mark on the
// island's position) are two INDEPENDENT register shapes. This file proves BOTH invert through the
// SAME `invert`/History engine in ONE undo walk, in the SAME doc, in the SAME transaction.
// `@zettel/test-islands` supplies both islands and `testSchema`, which declares the probe's flag,
// without this file importing `@zettel/view-dom` (that shielding is test-islands' reason to exist).
import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text, marker, island } from "./fixtures.js";
import { docAtPath } from "./islands.js";
import { materialize, offsetOf, positionCount, type Doc } from "./doc.js";
import { spliceAt } from "./ops.js";
import { tx, apply, invert } from "./transaction.js";
import { attributesAt, setIslandAttr } from "./marks.js";
import { emptyHistory, commit, undo, redo } from "./history.js";
import { addMark } from "@zettel/test-islands/bound";
import { tableIsland, removeRow, probeIsland, setFlag, testSchema } from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";
import type { PositionId } from "./ids.js";
import { liveBlockIds } from "./whole-record.js";

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found");
  return isl;
};
const rowRemoved = (table: IslandRun, row: PositionId): boolean =>
  !liveBlockIds(table.slots["rows"]!).some((id) => id.peer === row.peer && id.counter === row.counter);
// The probe's flag as the model reads it: the winning `flag` mark on the probe's position.
const flagAt = (d: Doc, probe: PositionId): unknown => attributesAt(d, offsetOf(d, probe)!)["flag"];
const flagOf = (d: Doc): unknown => flagAt(d, PROBE);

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

  const inv = invert(t, before, undefined, testSchema);

  // ONE inverse tx, carrying BOTH halves — not two separate corrections.
  expect(inv.ops.map((op) => op.op).sort()).toEqual(["mark", "splice"]);

  const restored = apply(after, inv);
  expect(rowRemoved(findTable(restored), ROW)).toBe(false); // table half restored
  expect(flagOf(restored)).toBeUndefined(); // probe half restored to before's: no flag at all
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
  ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
  expect(rowRemoved(findTable(d), ROW)).toBe(false);
  expect(flagOf(d)).toBeUndefined();

  // ONE redo call reapplies BOTH.
  ({ doc: d, history: h } = redo(h, d, alloc, 0, testSchema));
  expect(rowRemoved(findTable(d), ROW)).toBe(true);
  expect(flagOf(d)).toBe(true);
});

// A second composite scenario: the pre-op values are non-default (the row already dead from a
// PRIOR transaction; the flag already set from a PRIOR transaction), so the composite
// undo must restore each half to its OWN true prior value, not a naive "flip"/default — the
// same base-diff discipline "undo of setFlag restores the earlier value" pins for the flag alone,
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

  ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
  expect(rowRemoved(findTable(d), ROW)).toBe(true); // restored to the seed's dead verdict, not "revived"
  expect(flagOf(d)).toBe(true); // restored to the seed's flagged verdict, not "cleared"

  ({ doc: d, history: h } = redo(h, d, alloc, 0, testSchema));
  expect(rowRemoved(findTable(d), ROW)).toBe(false);
  expect(flagOf(d)).toBe(false);
});

test("a transaction that inserts an island and writes inside its slot commits, undoes and redoes", () => {
  const islandId = pid("i", 0);
  const path = [{ islandId, slotId: "body" }];
  const before: Doc = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "x"));
  const body: Doc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "ab"));
  const t = tx(
    { origin: "test", peer: "a" },
    { op: "splice", deleteIds: [], insert: { after: pid("m", 1), content: [probeIsland(islandId, body)] } },
    spliceAt(body, 3, 0, [text(pid("a", 2), "c")], undefined, path),
    addMark(body, 1, 3, "bold", pid("a", 3), true, path, testSchema),
  );
  let d = apply(before, t);
  let h = emptyHistory("a");
  expect(() => { h = commit(h, t, before); }).not.toThrow();
  const alloc = createAllocator("a", 1_000_000);
  const liveIsland = (x: Doc): boolean => [...x.store.runs()].some((r) => r.kind === "island" && !r.deleted);
  const inside = (x: Doc): string => `${materialize(docAtPath(x, path))}|${attributesAt(docAtPath(x, path), 1)["bold"]}`;
  expect(liveIsland(d)).toBe(true);
  expect(inside(d)).toBe(" abc|true");

  ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
  expect(liveIsland(d)).toBe(false);
  expect(materialize(d)).toBe(materialize(before));

  ({ doc: d, history: h } = redo(h, d, alloc, 0, testSchema));
  expect(liveIsland(d)).toBe(true);
  expect(inside(d)).toBe(" abc|true");
});

test("undo after a skipped path mark does not throw", () => {
  const start: Doc = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy"));
  const alloc = createAllocator("a", 1_000_000);
  const typed = tx({ origin: "test", peer: "a" }, spliceAt(start, 3, 0, [text(pid("a", 1), "T")]));
  let d = apply(start, typed);
  let h = commit(emptyHistory("a"), typed, start);
  // A mark into the slot of an island this document never held: the apply skips it.
  const gone = [{ islandId: pid("gone", 0), slotId: "body" }];
  const marked = tx({ origin: "test", peer: "a" }, setIslandAttr(pid("gone", 1), "bold", true, pid("a", 2), gone));
  const skips: string[] = [];
  const before = d;
  d = apply(d, marked, (s) => skips.push(s.code));
  expect(skips).toEqual(["island-absent"]);
  expect(() => { h = commit(h, marked, before); }).not.toThrow();
  const h1 = h;

  expect(() => { ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema)); }).not.toThrow();
  expect(h).not.toBe(h1); // the skipped unit is consumed, not stuck
  expect(materialize(d)).toBe(" xyT");
  ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
  expect(materialize(d)).toBe(" xy");
});

test("one undo restores a text edit, a slot edit and an island attribute made in one unit", () => {
  const path = [{ islandId: PROBE, slotId: "body" }];
  const body: Doc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "ab"));
  let d: Doc = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy"), probeIsland(PROBE, body));
  const meta = { origin: "test", peer: "a", undoGroup: "one" };
  const state = (x: Doc): string => `${materialize(x)}|${materialize(docAtPath(x, path))}|${String(flagAt(x, PROBE))}`;
  const start = state(d);
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  for (const t of [
    tx(meta, spliceAt(d, 3, 0, [text(pid("a", 1), "T")])),
    tx(meta, spliceAt(body, 3, 0, [text(pid("a", 2), "S")], undefined, path)),
    tx(meta, setFlag(PROBE, pid("a", 3), true)),
  ]) {
    const before = d;
    d = apply(d, t);
    h = commit(h, t, before);
  }
  const edited = state(d);
  expect(edited).toBe(" xyT￼| abS|true");

  ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
  expect(state(d)).toBe(start);
  expect(start).toBe(" xy￼| ab|undefined");

  ({ doc: d, history: h } = redo(h, d, alloc, 0, testSchema));
  expect(state(d)).toBe(edited);
});

test("setFlag is an attribute mark: last writer by clock wins, both delivery orders", () => {
  expect(setFlag(PROBE, pid("a", 1), true)).toEqual(setIslandAttr(PROBE, "flag", true, pid("a", 1)));
  const seed: Doc = doc(probeIsland(PROBE, doc()));
  const write = (peer: string, clock: number, value: boolean) =>
    tx({ peer, origin: "test", clock }, setFlag(PROBE, pid(peer, 1), value));
  const both = (a: ReturnType<typeof write>, b: ReturnType<typeof write>): Doc[] =>
    [apply(apply(seed, a), b), apply(apply(seed, b), a)];
  for (const d of both(write("a", 5, false), write("b", 5, true))) expect(flagAt(d, PROBE)).toBe(true);
  for (const d of both(write("a", 6, false), write("b", 5, true))) expect(flagAt(d, PROBE)).toBe(false);
  for (const d of both(write("a", 6, true), write("b", 5, false))) expect(flagAt(d, PROBE)).toBe(true);
});

test("undo of setFlag restores the earlier value", () => {
  const seedBase: Doc = doc(probeIsland(PROBE, doc()));
  const seed = tx({ origin: "seed", peer: "0" }, setFlag(PROBE, pid("0", 1), true));
  let d = apply(seedBase, seed);
  expect(flagAt(d, PROBE)).toBe(true);
  const t = tx({ origin: "test", peer: "a" }, setFlag(PROBE, pid("a", 1), false));
  const before = d;
  d = apply(d, t);
  expect(flagAt(d, PROBE)).toBe(false);
  let h = commit(emptyHistory("a"), t, before);
  ({ doc: d, history: h } = undo(h, d, createAllocator("a", 1_000_000), 0, testSchema));
  expect(flagAt(d, PROBE)).toBe(true);
});

// ── Pin 9: interleaved group-undo — island writes mixed with text/mark ops, same AND adjacent txs ──

// A composite fingerprint over everything this scenario can change: materialized text, every
// offset's mark attrs, the table row's liveness, and the probe's flag verdict. Plain
// string equality on this catches ANY divergence — text, marks, OR either island's register
// state — so "each undo/redo step exact" is one assertion per step, not four. The flag is an
// attribute mark, so undoing past its first write leaves no flag at all, exactly as before it.
const snap = (d: Doc): string => {
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return JSON.stringify({
    text: materialize(d),
    attrs,
    rowDead: rowRemoved(findTable(d), ROW),
    flag: flagOf(d) ?? "absent",
  });
};

test("interleaved group-undo (pin 9): a table row splice and probe flag writes mixed with text/mark ops, in the SAME and ADJACENT transactions, undo/redo exact at every step", () => {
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

  // Unit 4: an island attribute ALONE — setFlag (probe half, on its own).
  {
    const before = d;
    const t = tx({ origin: "test", peer: "a" }, setFlag(PROBE, pid("a", 4), true));
    d = apply(d, t); h = commit(h, t, before);
    snapshots.push(d);
  }
  expect(flagOf(d)).toBe(true);

  // Unit 5: island attribute AND text op TOGETHER in the SAME transaction — a text insert at the end,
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
    ({ doc: d, history: h } = undo(h, d, alloc, 0, testSchema));
    walkStates.push(d);
  }
  for (let i = 0; i <= k; i++) expect(snap(walkStates[i]!)).toBe(snap(snapshots[k - i]!));

  // Strict monotonicity: every unit here is a real, visible change, so no two consecutive
  // undo steps may coincide (would indicate a step silently no-op'd).
  for (let i = 1; i <= k; i++) expect(snap(walkStates[i]!)).not.toBe(snap(walkStates[i - 1]!));

  // Redo k times: walks symmetrically back to the final state.
  let rd = walkStates[k]!, rh = h;
  const redoStates: Doc[] = [rd];
  for (let j = 0; j < k; j++) {
    ({ doc: rd, history: rh } = redo(rh, rd, alloc, 0, testSchema));
    redoStates.push(rd);
  }
  for (let j = 0; j <= k; j++) expect(snap(redoStates[j]!)).toBe(snap(walkStates[k - j]!));
  expect(snap(redoStates[k]!)).toBe(snap(walkStates[0]!)); // full redo restores the original final doc exactly
});
