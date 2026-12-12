import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, island } from "./fixtures.js";
import {
  sumTree,
  debugBuildTreeCount,
  debugIdIndexSetCount,
  debugResetBuildTreeCount,
  debugResetIdIndexSetCount,
  debugCheckTree,
} from "./sumtree.js";
import { arrayStore } from "./array-store.js";
import { debugIdMapAllocCount, debugResetIdMapAllocCount } from "./id-hamt.js";
import { debugLivenessKeyCount, debugResetLivenessKeyCount } from "./ops.js";
import type { Run } from "./runs.js";

// SumTree unit tests — mirror array-store.test.ts so the backend is testable in
// isolation before the differential harness.

test("sumTree reports live/full length and iterates runs", () => {
  const s = sumTree([text(pid("a", 0), "ab"), marker(pid("a", 2), "paragraph")]);
  expect(s.liveLength()).toBe(3);
  expect(s.fullLength()).toBe(3);
  expect([...s.runs()]).toHaveLength(2);
  expect(s.positionIdAt(2)).toEqual(pid("a", 2));
  expect(s.offsetOf(pid("a", 1))).toBe(1);
});

// The root a pass returns over more than 32 nodes is packed, not wrapped: a leaf root split into 41
// pieces (2,560 pasted characters), and a root over two leaves whose pass returns 35 groups (a
// 70,000-character paste makes 1,096 leaves).
test.fails("a large paste into a one- or two-leaf document leaves no node with more than 32 children", () => {
  const one = sumTree([text(pid("a", 0), "hello")]).applySplice([], [], undefined, pid("a", 4), [text(pid("p", 0), "x".repeat(2_560))]);
  expect(debugCheckTree(one)).toMatchObject({ leaves: 41, depth: 2 });
  const two = sumTree([text(pid("a", 0), "y".repeat(128))]).applySplice([], [], undefined, pid("a", 10), [text(pid("p", 0), "x".repeat(70_000))]);
  expect(debugCheckTree(two)).toMatchObject({ leaves: 1_096, depth: 3 });
  expect(two.offsetOf(pid("p", 69_999))).toBe(70_010);
});

test("sumTree.applySplice tombstones deletes and returns a NEW store (old unchanged)", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []); // delete 'b'
  expect(s2.liveLength()).toBe(2); // 'b' tombstoned
  expect(s.liveLength()).toBe(3); // old store unchanged (immutability)
  expect(s2.isDeleted(pid("a", 1))).toBe(true);
});

test("fullLength includes tombstones, liveLength does not", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []);
  expect(s2.fullLength()).toBe(3);
  expect(s2.liveLength()).toBe(2);
});

test("offsetOf returns null for a foreign id, and the collapse point for a dead id", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []); // delete 'b'
  expect(s2.offsetOf(pid("z", 9))).toBeNull();
  expect(s2.offsetOf(pid("a", 1))).toBe(1); // dead 'b' collapses to live offset before it
});

test("isDeleted is false for live ids and unknown ids", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  expect(s.isDeleted(pid("a", 0))).toBe(false);
  expect(s.isDeleted(pid("z", 9))).toBe(false);
});

test("positionIdAt throws RangeError past the live length", () => {
  const s = sumTree([text(pid("a", 0), "ab")]);
  expect(() => s.positionIdAt(2)).toThrow(RangeError);
});

test("blockAt finds the nearest preceding marker id, skipping dead runs", () => {
  const s = sumTree([
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "hi"),
    marker(pid("a", 3), "paragraph"),
    text(pid("a", 4), "yo"),
  ]);
  expect(s.blockAt(0)).toBeNull(); // at the first marker itself: nothing precedes it
  expect(s.blockAt(1)).toEqual(pid("a", 0)); // 'h' is preceded by the first marker
  expect(s.blockAt(2)).toEqual(pid("a", 0)); // 'i' still under the first marker
  expect(s.blockAt(4)).toEqual(pid("a", 3)); // 'y' preceded by the second marker
});

test("blockAt skips a deleted marker when computing the nearest preceding one", () => {
  const s = sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")]);
  const s2 = s.applySplice([pid("a", 0)], [], pid("del", 0), pid("a", 1), []); // tombstone the marker
  expect(s2.blockAt(0)).toBeNull(); // 'h', now at live offset 0, has no live preceding marker
});

// ── blockAt contract, pinned for the projector, which consumes it ────────────
//
// Contract: blockAt(o) = the id of the nearest LIVE marker whose live position is
// STRICTLY LESS THAN o (a marker does not precede itself at its own offset); null
// if no live marker precedes o. Verified bit-identical across both backends below
// (restated from an earlier `<= o` draft that neither backend implements; both
// backends already agreed on strictly-less-than before this test was written, so
// the contract text was corrected to match reality, not the code).
test.each([
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const)("blockAt returns the containing block marker (strictly-preceding contract) [%s]", (_name, mk) => {
  // [text "ab"(0,1)] [marker M(2)] [text "cd"(3,4)]
  const s = mk([text(pid("b", 0), "ab"), marker(pid("b", 2), "paragraph"), text(pid("b", 3), "cd")]);
  expect(s.blockAt(0)).toBeNull();           // nothing precedes 'a'
  expect(s.blockAt(1)).toBeNull();           // nothing precedes 'b'
  expect(s.blockAt(2)).toBeNull();           // AT the marker itself: it does not precede itself
  expect(s.blockAt(3)).toEqual(pid("b", 2)); // 'c' is preceded by M
  expect(s.blockAt(4)).toEqual(pid("b", 2)); // 'd' is preceded by M

  // Two markers: blockAt returns the LATER marker for offsets past it.
  const s2 = mk([
    marker(pid("b", 0), "paragraph"),
    text(pid("b", 1), "x"),
    marker(pid("b", 2), "heading"),
    text(pid("b", 3), "y"),
  ]);
  expect(s2.blockAt(3)).toEqual(pid("b", 2)); // 'y' is preceded by the SECOND marker, not the first

  // Tombstoned marker: blockAt must skip the dead marker and return the nearest LIVE one.
  const s3 = s2.applySplice([pid("b", 2)], [], pid("del", 0), "doc-start", []); // tombstone the "heading" marker
  expect(s3.blockAt(2)).toEqual(pid("b", 0)); // 'y' (now live offset 2) skips the dead marker
});

test("chunks() yields leaves with stable ids; version bumps on run change, holds when unchanged", () => {
  const s = sumTree([text(pid("a", 0), "a")]);
  const c0 = [...s.chunks()][0]!;
  expect(c0.version).toBe(0);

  const s2 = s.applySplice([], [], undefined, pid("a", 0), [text(pid("b", 0), "X")]); // leaf runs change
  const c1 = [...s2.chunks()][0]!;
  expect(c1.id).toBe(c0.id); // stable chunk id (positional reuse)
  expect(c1.version).toBe(1); // bumped

  const s3 = s2.applySplice([], [], undefined, "doc-start", []); // no-op splice: leaf runs unchanged
  const c2 = [...s3.chunks()][0]!;
  expect(c2.id).toBe(c1.id);
  expect(c2.version).toBe(1); // held (content-equal to previous)
});

test("summary-guided reads over a MULTI-LEAF tree (>64 positions) stay correct", () => {
  // 200 markers → forces several leaves (LEAF_TARGET 64) and internal nodes.
  const runs: Run[] = [];
  for (let i = 0; i < 200; i++) runs.push(marker(pid("a", i), "paragraph"));
  const s = sumTree(runs);
  expect(s.liveLength()).toBe(200);
  expect([...s.chunks()].length).toBeGreaterThan(1); // genuinely multi-leaf
  expect(s.positionIdAt(0)).toEqual(pid("a", 0));
  expect(s.positionIdAt(199)).toEqual(pid("a", 199));
  expect(s.offsetOf(pid("a", 150))).toBe(150);
  expect(s.blockAt(150)).toEqual(pid("a", 149)); // nearest preceding marker across leaves
});

// ── Path-copy identity ──────────────────────────────────────────────────────
//
// Rebuild-first re-chunks the WHOLE flattened run list from scratch on every edit
// (chunkRuns packs by cumulative FULL length across the entire list), so an insert
// anywhere before the end shifts every downstream atom's position by one and — even
// though no leaf's actual CONTENT changed semantically — chunkRuns' positional
// re-slicing makes runsEqual disagree with the old leaf at that index for every
// leaf from the insertion point on, bumping ALL of their versions. That is exactly
// the deficiency path-copy fixes: this test would fail against rebuild-first (many
// leaves touched), and only passes once leaf identity is structural.
test("path-copy fast path: an interior insert only bumps the target leaf's version — every other leaf keeps id AND version", () => {
  // 8 groups of [50-char text run, 1 marker] = 51 atoms/group. LEAF_TARGET=64 packs
  // exactly one group per leaf (a 2nd group would overflow at 102), so every leaf
  // lands at 51/64 — 13 atoms of SLACK — leaving room for a non-overflowing insert
  // (a fully-packed leaf, like 200 unit-length markers alone would produce, has no
  // slack and every insert legitimately falls back to the split path instead).
  const runs: Run[] = [];
  let c = 0;
  for (let i = 0; i < 8; i++) {
    runs.push(text(pid("a", c), "x".repeat(50)));
    c += 50;
    runs.push(marker(pid("a", c), "paragraph"));
    c += 1;
  }
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(8); // genuinely multi-leaf, one group per leaf

  // Insert well inside the SECOND leaf's text run (leaves[1] spans full-offsets
  // [51, 102); id "a",70 is interior to its text run), away from both its seams.
  const s2 = s.applySplice([], [], undefined, pid("a", 70), [marker(pid("z", 0), "paragraph")]);
  const after = [...s2.chunks()];

  expect(after.length).toBe(before.length); // no split/merge — pure single-leaf edit
  let touched = 0;
  for (let i = 0; i < before.length; i++) {
    expect(after[i]!.id).toBe(before[i]!.id); // ids never change on this path
    if (after[i]!.version !== before[i]!.version) {
      touched++;
      expect(after[i]!.version).toBe(before[i]!.version + 1);
    } else {
      // MECHANISM proof (not just output): the untouched leaf's runs array is the SAME
      // object — genuine reference sharing, not a rebuild that yields equal-but-new arrays
      // (a smart-rebuild impostor would pass the id/version checks but fail this).
      expect(after[i]!.runs).toBe(before[i]!.runs);
    }
  }
  expect(touched).toBe(1); // ONLY the target leaf moved — every other leaf is structurally shared
  expect(after[1]!.version).toBe(before[1]!.version + 1); // and it's specifically leaves[1]
});

// A pure delete (no insert) always passes `after: "doc-start"` at the RunStore
// boundary — ops.ts's spliceAt omits `insert` entirely when content is empty (see
// ops.ts's applyOp), so `after` carries no information about WHERE the delete is.
// A target-resolution that (mis-)used `after` to locate the edited leaf would
// wrongly aim a delete anywhere in the doc at leaf 0. This pins the fix: leaf 0 must
// be unaffected by a delete that lives entirely in a later leaf.
test("a delete-only splice (after='doc-start') targets the leaf holding the deleted id, not leaf 0", () => {
  const runs: Run[] = [];
  for (let i = 0; i < 200; i++) runs.push(marker(pid("a", i), "paragraph"));
  const s = sumTree(runs);
  const before = [...s.chunks()];

  const s2 = s.applySplice([pid("a", 90)], [], pid("del", 0), "doc-start", []); // marker 90 lives in leaves[1], not leaves[0]
  const after = [...s2.chunks()];

  expect(s2.isDeleted(pid("a", 90))).toBe(true);
  expect(after[0]!.version).toBe(before[0]!.version); // leaf 0 explicitly unaffected
  expect(after[1]!.version).toBe(before[1]!.version + 1); // the actually-edited leaf bumped
});

// ── Leaf split + stable ids ─────────────────────────────────────────────────
//
// Path-copy's overflow case: an insert that pushes a leaf past LEAF_TARGET splits
// it (balanced, not lopsided) instead of falling back to rebuild-first. This is the
// bounded-dirty guarantee for splits — the differential harness can't see leaf
// VERSIONS (only observable behavior), so this unit test is the actual gate for
// "only the split leaf + the new leaf changed, everything downstream is untouched".
test("leaf split: insert overflow splits the target leaf (left keeps id+version+1, right is fresh) — downstream leaves keep id AND version", () => {
  const runs: Run[] = [
    text(pid("a", 0), "x".repeat(64)), // leaf 0 — exactly LEAF_TARGET, no slack: will overflow
    text(pid("b", 0), "y".repeat(64)), // leaf 1 — seam neighbor, adjacent to the split
    text(pid("c", 0), "z".repeat(64)), // leaf 2 — further downstream, not even a seam neighbor
  ];
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(3); // one full leaf per run, no slack anywhere

  const s2 = s.applySplice([], [], undefined, pid("a", 10), [text(pid("ins", 0), "Q")]); // insert 1 atom well inside leaf 0
  const after = [...s2.chunks()];

  // (a) materialize correct
  const materialized = [...s2.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("");
  expect(materialized).toBe("x".repeat(11) + "Q" + "x".repeat(53) + "y".repeat(64) + "z".repeat(64));
  expect(s2.liveLength()).toBe(64 + 1 + 64 + 64);

  // (b) chunk count increased by exactly 1 (one leaf became two)
  expect(after.length).toBe(before.length + 1);

  // (c) the split leaf kept its id (left) with version+1; a new-id right leaf appeared
  expect(after[0]!.id).toBe(before[0]!.id);
  expect(after[0]!.version).toBe(before[0]!.version + 1);
  expect(after[1]!.id).not.toBe(before[0]!.id);
  expect(before.some((c) => c.id === after[1]!.id)).toBe(false); // genuinely fresh id, never reused
  // both halves together reconstruct the overflowed leaf's content
  const splitContent = (after[0]!.runs as Run[]).concat(after[1]!.runs as Run[])
    .map((r) => (r.kind === "text" ? r.text : "")).join("");
  expect(splitContent).toBe("x".repeat(11) + "Q" + "x".repeat(53));
  expect(after[0]!.runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 0), 0)).toBeLessThanOrEqual(64);
  expect(after[1]!.runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 0), 0)).toBeLessThanOrEqual(64);

  // (d) all downstream leaves kept their id AND version — the bounded-dirty guarantee
  expect(after[2]!.id).toBe(before[1]!.id);
  expect(after[2]!.version).toBe(before[1]!.version);
  expect(after[3]!.id).toBe(before[2]!.id);
  expect(after[3]!.version).toBe(before[2]!.version);
});

// A leaf split's new right leaf is one extra CHILD for the split leaf's parent. If
// that parent already has FANOUT (32) children, absorbing the extra one overflows it
// — rebuildAndSplit's rare, multi-level propagation path: split the parent into 2
// balanced internal nodes and recurse up (a new root if the OLD root itself
// overflows, as here). This is genuine path-copy propagation, not a
// fallback-to-rebuild-first escape hatch — proven by construction: 32
// leaves, each exactly LEAF_TARGET (so `buildTree` packs them under one root with
// exactly FANOUT children, no slack), then split leaf 0 and confirm every read
// (chunks/materialize/positionIdAt/offsetOf) is still correct across every leaf,
// including right across the NEW internal-node boundary the parent split introduced.
test("leaf split propagates through parent overflow: root splits, all reads stay correct across the new internal boundary", () => {
  const runs: Run[] = [];
  for (let i = 0; i < 32; i++) runs.push(text(pid(`L${i}`, 0), "x".repeat(64))); // 32 leaves = exactly FANOUT, no slack
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(32); // one full leaf per run — root already has FANOUT children

  const s2 = s.applySplice([], [], undefined, pid("L0", 10), [text(pid("ins", 0), "Q")]); // overflow leaf 0 -> parent gains a 33rd child
  const after = [...s2.chunks()];

  expect(after.length).toBe(33); // leaf 0 split into 2; parent (33 children) split into 2 internal nodes under a new root
  expect(s2.liveLength()).toBe(32 * 64 + 1);

  // materialize correct end-to-end
  const expected = "x".repeat(11) + "Q" + "x".repeat(53) + "x".repeat(64).repeat(31);
  const materialized = [...s2.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("");
  expect(materialized).toBe(expected);

  // reads stay correct at every original leaf's start, including straight across the
  // NEW internal-node split point introduced partway through (mid ≈ 16-17 of 33
  // leaves) — a broken parent split would misroute summary-guided descent right
  // there. Leaf 0's original 64 atoms are now 65 (the split absorbed the insert), so
  // leaves L1..L31 each start 1 atom later than before.
  let offset = 65; // end of the split leaf's combined content == start of L1
  for (let i = 1; i < 32; i++) {
    expect(s2.positionIdAt(offset)).toEqual(pid(`L${i}`, 0));
    expect(s2.offsetOf(pid(`L${i}`, 0))).toBe(offset);
    offset += 64;
  }
  expect(offset).toBe(s2.liveLength());

  // leaf 0 kept its id (left, version+1); every leaf from index 2 on (L1..L31) kept
  // its id AND version unchanged — the split + parent restructuring touched only
  // leaf 0's path, everything else shared by reference regardless of the new
  // internal-node grouping above it.
  expect(after[0]!.id).toBe(before[0]!.id);
  expect(after[0]!.version).toBe(before[0]!.version + 1);
  for (let i = 1; i < 32; i++) {
    expect(after[i + 1]!.id).toBe(before[i]!.id);
    expect(after[i + 1]!.version).toBe(before[i]!.version);
  }
});

// A paste so large that ONE leaf's split alone
// produces more new children than a fixed 2-way parent split can absorb
// without EITHER half itself exceeding FANOUT (32). 2500 atoms into leaf 0 of
// a 64-atom leaf -> ceil((64+2500)/64) = 41 pieces, so leaf 0's parent goes
// from 32 children to 31 + 41 = 72 -- a naive 2-way cut would produce two
// 36-child internal nodes, each still over FANOUT. rebuildAndSplit now packs
// parent overflow into ceil(len/FANOUT) balanced groups instead (mirrors
// buildTree's own packing) specifically to avoid that. This test only asserts
// what's externally OBSERVABLE (every read stays correct) -- the internal
// Node/Internal shape isn't exported, so the fanout invariant itself can't be
// asserted directly from outside the module; the differential harness's
// "large single paste" property (differential.test.ts) is the accompanying
// bit-identical-to-arrayStore proof for the same shape.
test("leaf split propagates through a HUGE parent overflow (>2x FANOUT new children): all reads stay correct", () => {
  const runs: Run[] = [];
  for (let i = 0; i < 32; i++) runs.push(text(pid(`L${i}`, 0), "x".repeat(64))); // 32 leaves = exactly FANOUT, no slack
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(32);

  const pasteLen = 2500;
  const s2 = s.applySplice([], [], undefined, pid("L0", 10), [text(pid("ins", 0), "Q".repeat(pasteLen))]);
  const after = [...s2.chunks()];
  expect(after.length).toBe(31 + Math.ceil((64 + pasteLen) / 64)); // leaf 0's split pieces + the other 31 untouched leaves

  expect(s2.liveLength()).toBe(32 * 64 + pasteLen);
  const materialized = [...s2.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("");
  expect(materialized.length).toBe(32 * 64 + pasteLen);
  expect(materialized).toBe("x".repeat(11) + "Q".repeat(pasteLen) + "x".repeat(53) + "x".repeat(64).repeat(31));

  // positionIdAt/offsetOf correct at every original leaf's start, straight
  // across however many new internal-node boundaries the balanced parent
  // packing introduced.
  let offset = 64 + pasteLen; // end of leaf 0's combined (now split-into-many) content == start of L1
  for (let i = 1; i < 32; i++) {
    expect(s2.positionIdAt(offset)).toEqual(pid(`L${i}`, 0));
    expect(s2.offsetOf(pid(`L${i}`, 0))).toBe(offset);
    offset += 64;
  }
  expect(offset).toBe(s2.liveLength());

  // leaf 0 kept its id (left-most split piece, version+1); every leaf from
  // L1..L31 kept its id AND version unchanged, at whatever new array index the
  // extra split pieces pushed it to.
  expect(after[0]!.id).toBe(before[0]!.id);
  expect(after[0]!.version).toBe(before[0]!.version + 1);
  const tailStart = after.length - 31;
  for (let i = 1; i < 32; i++) {
    expect(after[tailStart + i - 1]!.id).toBe(before[i]!.id);
    expect(after[tailStart + i - 1]!.version).toBe(before[i]!.version);
  }
});

test("a long text run is split across leaves but reads/offsets stay per-id correct", () => {
  const long = "x".repeat(150);
  const s = sumTree([text(pid("a", 0), long)]);
  expect(s.liveLength()).toBe(150);
  expect([...s.chunks()].length).toBeGreaterThan(1); // split into multiple leaves
  expect(s.positionIdAt(100)).toEqual(pid("a", 100));
  expect(s.offsetOf(pid("a", 100))).toBe(100);
  // materialized text (via runs flatten) is unchanged by the split
  expect([...s.runs()].map((r) => (r.kind === "text" ? r.text : "")).join("")).toBe(long);
});

// ── replaceRun locality ─────────────────────────────────────────────────────
//
// The whole point of replaceRun over "delete + re-insert" (which would go through
// applySplice) is that it path-copies ONLY the leaf holding the replaced run — every
// other leaf, including its immediate seam neighbors, keeps both its id AND its
// version. This is the same "bounded-dirty" guarantee the path-copy applySplice unit
// tests above pin for inserts/splits, restated for replaceRun.
test("replaceRun path-copies only the leaf holding the run — every other leaf keeps id AND version", () => {
  // 3 leaves: [64-char text] [island] [64-char text] — LEAF_TARGET=64 with no slack
  // on the text runs forces the island into its own leaf, isolated from both neighbors.
  const islandId = pid("i", 0);
  const isl = island(islandId, "table", { rows: 1 });
  const runs: Run[] = [text(pid("a", 0), "x".repeat(64)), isl, text(pid("c", 0), "y".repeat(64))];
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(3); // one leaf per run, island isolated

  const updated = island(islandId, "table", { rows: 2 });
  const s2 = s.replaceRun(islandId, updated);
  const after = [...s2.chunks()];

  expect(after.length).toBe(before.length); // no split/merge
  expect(s2.liveLength()).toBe(s.liveLength());
  expect(s2.fullLength()).toBe(s.fullLength());

  // Only the island's own leaf (index 1) changed; index 0 and 2 keep id AND version,
  // and — MECHANISM proof — their runs arrays are the SAME objects (genuine reference
  // sharing / path-copy, which a full rebuild yielding equal-but-new arrays would fail).
  expect(after[0]!.id).toBe(before[0]!.id);
  expect(after[0]!.version).toBe(before[0]!.version);
  expect(after[0]!.runs).toBe(before[0]!.runs);
  expect(after[2]!.id).toBe(before[2]!.id);
  expect(after[2]!.version).toBe(before[2]!.version);
  expect(after[2]!.runs).toBe(before[2]!.runs);

  expect(after[1]!.id).toBe(before[1]!.id); // island's leaf keeps its id (same position, path-copy not rebuild)
  expect(after[1]!.version).toBe(before[1]!.version + 1);
  expect((after[1]!.runs as Run[]).find((r) => r.kind === "island")).toEqual(updated);

  // old store's chunks are untouched (immutability)
  expect([...s.chunks()][1]!.runs.find((r) => r.kind === "island")).toEqual(isl);
});

// ── idIndex is a persistent HAMT, updated INCREMENTALLY per edit ─
//
// The point of wiring the HAMT in (over a flat rebuilt-every-edit Map) is that a
// path-copy edit only needs to `.set` the CHANGED leaves' atoms into the PREVIOUS
// version's idIndex — every unchanged leaf's entries are shared, untouched. This
// pins that mechanism two ways: (1) a counter proof that an interior edit sets
// O(one leaf) idIndex entries, not O(every leaf in the doc) — i.e. the incremental
// path actually ran, not a disguised full rebuild; (2) the retained OLD store's
// id-space reads (offsetOf/isDeleted, which — unlike materialize/project — read
// idIndex directly) stay correct after the edit, proving the incremental `.set`
// never corrupted the version the old store still points at (mirrors the
// differential harness's "immutability: a retained old version is never mutated
// by later edits" property, focused specifically on idIndex).
test("incremental idIndex update sets only the touched leaf's atoms, and a retained old version's id-space reads stay intact", () => {
  // 20 groups of [50-char text run, 1 marker] = 51 atoms/group, one group per leaf
  // (LEAF_TARGET=64 packs exactly one group per leaf, same shape as the path-copy
  // identity test above) — a genuinely multi-leaf doc (1020 atoms across 20 leaves).
  const runs: Run[] = [];
  let c = 0;
  const groups = 20;
  for (let i = 0; i < groups; i++) {
    runs.push(text(pid("a", c), "x".repeat(50)));
    c += 50;
    runs.push(marker(pid("a", c), "paragraph"));
    c += 1;
  }
  const totalAtoms = c; // 51 * 20 = 1020
  const s = sumTree(runs);
  const before = [...s.chunks()];
  expect(before.length).toBe(groups); // genuinely multi-leaf

  // Sample an id in the LAST leaf, far from the edit below — its idIndex entry
  // must be untouched by an edit to leaf[1].
  const farId = pid("a", totalAtoms - 1); // last group's marker
  const farOffsetBefore = s.offsetOf(farId);
  const farDeletedBefore = s.isDeleted(farId);
  expect(farOffsetBefore).not.toBeNull();

  debugResetIdIndexSetCount();
  // Interior insert into leaf[1] (same shape/position as the path-copy identity
  // test above): only leaf[1] changes, no split, no seam neighbor touched.
  const s2 = s.applySplice([], [], undefined, pid("a", 70), [marker(pid("z", 0), "paragraph")]);
  const setCount = debugIdIndexSetCount();

  expect([...s2.chunks()].length).toBe(before.length); // no split — single-leaf edit
  // O(edit): only the one touched leaf's atoms (~52, post-insert) got new idIndex
  // entries — nowhere near the full doc's 1020 atoms. A disguised full rebuild
  // would set ~totalAtoms entries regardless of doc size; this bound only holds
  // because the incremental path threads the PREVIOUS idIndex through and sets
  // just the changed leaf.
  expect(setCount).toBeGreaterThan(0);
  expect(setCount).toBeLessThan(totalAtoms / 4);

  // The retained OLD store (`s`) is untouched: its id-space reads for the far
  // sample are unchanged, and its full chunk list is unchanged too — the real
  // guard that the incremental HAMT `.set` used to build s2's idIndex never
  // mutated a node s's own idIndex still references.
  expect(s.offsetOf(farId)).toBe(farOffsetBefore);
  expect(s.isDeleted(farId)).toBe(farDeletedBefore);
  expect([...s.chunks()]).toEqual(before);
});

test("undo-shaped revive over a bounded leaf range does not call buildTree and matches arrayStore", () => {
  const runs: Run[] = [];
  for (let i = 0; i < 3_000; i++) runs.push(marker(pid("base", i), "paragraph"));

  const baseTree = sumTree(runs);
  const baseArray = arrayStore(runs);
  expect([...baseTree.chunks()].length).toBeGreaterThan(10);

  const deleteIds = Array.from({ length: 1_200 }, (_, i) => pid("base", 900 + i));
  const deletedTree = baseTree.applySplice(deleteIds, [], pid("live", 0), "doc-start", []);
  const deletedArray = baseArray.applySplice(deleteIds, [], pid("live", 0), "doc-start", []);
  expect(deletedTree.liveLength()).toBe(1_800);
  expect(deletedTree.isDeleted(pid("base", 900))).toBe(true);
  expect(deletedTree.isDeleted(pid("base", 2_099))).toBe(true);

  debugResetBuildTreeCount();
  debugResetIdIndexSetCount();
  const revivedTree = deletedTree.applySplice([], deleteIds, pid("live", 1), "doc-start", []);
  const revivedArray = deletedArray.applySplice([], deleteIds, pid("live", 1), "doc-start", []);

  expect(debugBuildTreeCount()).toBe(0);
  expect(debugIdIndexSetCount()).toBeLessThan(runs.length);
  expect(revivedTree.liveLength()).toBe(baseTree.liveLength());
  expect(revivedTree.fullLength()).toBe(baseTree.fullLength());
  for (let offset = 0; offset < runs.length; offset++) {
    expect(revivedTree.positionIdAt(offset)).toEqual(revivedArray.positionIdAt(offset));
  }
  for (const sample of Array.from({ length: runs.length }, (_, i) => i)) {
    expect(revivedTree.offsetOf(pid("base", sample))).toBe(revivedArray.offsetOf(pid("base", sample)));
    expect(revivedTree.isDeleted(pid("base", sample))).toBe(false);
  }
});

// A whole-document delete resolves to EVERY leaf, so it is the shape that exposes
// whether `tryFastRangeDelete` shares one delete-key set across the leaves it splices
// or rebuilds that set inside each one. Rebuilding costs O(leaves x ids) -- on the
// large real document (12,665 live positions over 471 leaves) that measured 5.88M key
// builds against 12,932 atoms of real work, and made undo of a select-all delete take
// ~330ms per apply. The honest bound is O(ids + atoms): the set once, plus one key per
// atom actually visited. Pinned as a COUNT, not a duration, so it cannot flake.
test("a delete spanning every leaf builds the delete-key set once, not once per leaf", () => {
  const N = 2000; // >> LEAF_TARGET (64), so this spans ~32+ leaves
  const runs: Run[] = Array.from({ length: N }, (_, i) => text(pid("base", i), "x"));
  const tree = sumTree(runs);
  const deleteIds = Array.from({ length: N }, (_, i) => pid("base", i));

  debugResetLivenessKeyCount();
  const deleted = tree.applySplice(deleteIds, [], pid("live", 0), "doc-start", []);

  // Correctness first -- a cheap wrong answer is not the thing being pinned.
  expect(deleted.liveLength()).toBe(0);
  expect(deleted.fullLength()).toBe(N);

  // O(ids + atoms) = ~2N. Rebuilding per leaf would be ~32N. 4N leaves generous room
  // for the fallback/window call sites without admitting a per-leaf rebuild.
  expect(debugLivenessKeyCount()).toBeLessThan(4 * N);
});

// The index update after a multi-leaf edit rewrites one entry per atom of every changed
// leaf, and `IdMap.set` allocates a fresh frozen wrapper (plus two closures) per call --
// so the per-atom loop it used to run allocated thousands of maps of which only the last
// was ever observed. `setAll` folds them into one. Pinned as the RATIO the batching
// exists to create: entries written scales with the edit, wrappers allocated does not.
test("a multi-leaf edit allocates ONE idIndex map, not one per atom rewritten", () => {
  const N = 2000; // >> LEAF_TARGET (64) -- a whole-document delete rewrites every leaf
  const runs: Run[] = Array.from({ length: N }, (_, i) => text(pid("base", i), "x"));
  const tree = sumTree(runs);
  const deleteIds = Array.from({ length: N }, (_, i) => pid("base", i));

  debugResetIdIndexSetCount();
  debugResetIdMapAllocCount();
  const deleted = tree.applySplice(deleteIds, [], pid("live", 0), "doc-start", []);

  expect(deleted.liveLength()).toBe(0); // a cheap wrong answer is not what is being pinned
  expect(debugIdIndexSetCount()).toBe(N); // every atom's entry really was rewritten...
  expect(debugIdMapAllocCount()).toBe(1); // ...through a single folded write
});
