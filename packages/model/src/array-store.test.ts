import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker } from "./fixtures.js";
import { arrayStore } from "./array-store.js";
import { sumTree } from "./sumtree.js";

test("arrayStore reports live/full length and iterates runs", () => {
  const s = arrayStore([text(pid("a", 0), "ab"), marker(pid("a", 2), "paragraph")]);
  expect(s.liveLength()).toBe(3);
  expect(s.fullLength()).toBe(3);
  expect([...s.runs()]).toHaveLength(2);
  expect(s.positionIdAt(2)).toEqual(pid("a", 2));
  expect(s.offsetOf(pid("a", 1))).toBe(1);
});

test("arrayStore.applySplice tombstones deletes and returns a NEW store (old unchanged)", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
  expect([...s2.runs()].map((r: any) => r.text ?? "").join("")).not.toBe("");
  expect(s2.liveLength()).toBe(2);          // 'b' tombstoned
  expect(s.liveLength()).toBe(3);           // old store unchanged (immutability)
  expect(s2.isDeleted(pid("a", 1))).toBe(true);
});

test("arrayStore exposes one chunk whose version bumps on edit", () => {
  const s = arrayStore([text(pid("a", 0), "a")]);
  const v0 = [...s.chunks()][0]!.version;
  const s2 = s.applySplice([], pid("a", 0), [text(pid("b", 0), "X")]);
  expect([...s2.chunks()][0]!.version).toBe(v0 + 1);
  expect([...s2.chunks()][0]!.id).toBe([...s.chunks()][0]!.id); // stable chunk id
});

test("fullLength includes tombstones, liveLength does not", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
  expect(s2.fullLength()).toBe(3);
  expect(s2.liveLength()).toBe(2);
});

test("offsetOf returns null for a foreign id, and the collapse point for a dead id", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], pid("a", 0), []); // delete 'b'
  expect(s2.offsetOf(pid("z", 9))).toBeNull();
  expect(s2.offsetOf(pid("a", 1))).toBe(1); // dead 'b' collapses to live offset before it
});

test("isDeleted is false for live ids and unknown ids", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  expect(s.isDeleted(pid("a", 0))).toBe(false);
  expect(s.isDeleted(pid("z", 9))).toBe(false);
});

test("blockAt finds the nearest preceding marker id, skipping dead runs", () => {
  const s = arrayStore([
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "hi"),
    marker(pid("a", 3), "paragraph"),
    text(pid("a", 4), "yo"),
  ]);
  expect(s.blockAt(0)).toBeNull();       // at the first marker itself: nothing precedes it
  expect(s.blockAt(1)).toEqual(pid("a", 0)); // 'h' is preceded by the first marker
  expect(s.blockAt(2)).toEqual(pid("a", 0)); // 'i' still under the first marker
  expect(s.blockAt(4)).toEqual(pid("a", 3)); // 'y' preceded by the second marker
});

test("blockAt skips a deleted marker when computing the nearest preceding one", () => {
  const s = arrayStore([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")]);
  const s2 = s.applySplice([pid("a", 0)], pid("a", 1), []); // tombstone the marker
  expect(s2.blockAt(0)).toBeNull(); // 'h', now at live offset 0, has no live preceding marker
});

// ── blockAt contract, pinned for the M2 (Task 8) projector consumer ──────────
//
// Contract: blockAt(o) = the id of the nearest LIVE marker whose live position is
// STRICTLY LESS THAN o (a marker does not precede itself at its own offset); null
// if no live marker precedes o. Verified bit-identical across both backends below
// (see docs/decisions — restated from an earlier `<= o` draft that neither backend
// implements; both backends already agreed on strictly-less-than before this test
// was written, so the contract text was corrected to match reality, not the code).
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
