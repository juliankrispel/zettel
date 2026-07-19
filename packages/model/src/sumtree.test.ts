import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker } from "./fixtures.js";
import { sumTree } from "./sumtree.js";
import { arrayStore } from "./array-store.js";
import type { Run } from "./runs.js";

// SumTree unit tests — mirror array-store.test.ts so the backend is testable in
// isolation before the differential harness. See ADR 007.

test("sumTree reports live/full length and iterates runs", () => {
  const s = sumTree([text(pid("a", 0), "ab"), marker(pid("a", 2), "paragraph")]);
  expect(s.liveLength()).toBe(3);
  expect(s.fullLength()).toBe(3);
  expect([...s.runs()]).toHaveLength(2);
  expect(s.positionIdAt(2)).toEqual(pid("a", 2));
  expect(s.offsetOf(pid("a", 1))).toBe(1);
});

test("sumTree.applySplice tombstones deletes and returns a NEW store (old unchanged)", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
  expect(s2.liveLength()).toBe(2); // 'b' tombstoned
  expect(s.liveLength()).toBe(3); // old store unchanged (immutability)
  expect(s2.isDeleted(pid("a", 1))).toBe(true);
});

test("fullLength includes tombstones, liveLength does not", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []);
  expect(s2.fullLength()).toBe(3);
  expect(s2.liveLength()).toBe(2);
});

test("offsetOf returns null for a foreign id, and the collapse point for a dead id", () => {
  const s = sumTree([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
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
  const s2 = s.applySplice([pid("a", 0)], pid("a", 1), []); // tombstone the marker
  expect(s2.blockAt(0)).toBeNull(); // 'h', now at live offset 0, has no live preceding marker
});

// ── blockAt contract, pinned for the M2 (Task 8) projector consumer ──────────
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
  const s3 = s2.applySplice([pid("b", 2)], "doc-start", []); // tombstone the "heading" marker
  expect(s3.blockAt(2)).toEqual(pid("b", 0)); // 'y' (now live offset 2) skips the dead marker
});

test("chunks() yields leaves with stable ids; version bumps on run change, holds when unchanged", () => {
  const s = sumTree([text(pid("a", 0), "a")]);
  const c0 = [...s.chunks()][0]!;
  expect(c0.version).toBe(0);

  const s2 = s.applySplice([], pid("a", 0), [text(pid("b", 0), "X")]); // leaf runs change
  const c1 = [...s2.chunks()][0]!;
  expect(c1.id).toBe(c0.id); // stable chunk id (positional reuse)
  expect(c1.version).toBe(1); // bumped

  const s3 = s2.applySplice([], "doc-start", []); // no-op splice: leaf runs unchanged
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
