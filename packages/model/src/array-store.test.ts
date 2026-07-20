import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, island } from "./fixtures.js";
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
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []); // delete 'b'
  expect([...s2.runs()].map((r: any) => r.text ?? "").join("")).not.toBe("");
  expect(s2.liveLength()).toBe(2);          // 'b' tombstoned
  expect(s.liveLength()).toBe(3);           // old store unchanged (immutability)
  expect(s2.isDeleted(pid("a", 1))).toBe(true);
});

test("arrayStore exposes one chunk whose version bumps on edit", () => {
  const s = arrayStore([text(pid("a", 0), "a")]);
  const v0 = [...s.chunks()][0]!.version;
  const s2 = s.applySplice([], [], undefined, pid("a", 0), [text(pid("b", 0), "X")]);
  expect([...s2.chunks()][0]!.version).toBe(v0 + 1);
  expect([...s2.chunks()][0]!.id).toBe([...s.chunks()][0]!.id); // stable chunk id
});

test("fullLength includes tombstones, liveLength does not", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []); // delete 'b'
  expect(s2.fullLength()).toBe(3);
  expect(s2.liveLength()).toBe(2);
});

test("offsetOf returns null for a foreign id, and the collapse point for a dead id", () => {
  const s = arrayStore([text(pid("a", 0), "abc")]);
  const s2 = s.applySplice([pid("a", 1)], [], pid("del", 0), pid("a", 0), []); // delete 'b'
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
  const s2 = s.applySplice([pid("a", 0)], [], pid("del", 0), pid("a", 1), []); // tombstone the marker
  expect(s2.blockAt(0)).toBeNull(); // 'h', now at live offset 0, has no live preceding marker
});

// ── blockAt contract, pinned for the M2 (Task 8) projector consumer ──────────
//
// Contract: blockAt(o) = the id of the nearest LIVE marker whose live position is
// STRICTLY LESS THAN o (a marker does not precede itself at its own offset); null
// if no live marker precedes o. Verified bit-identical across both backends below
// (restated from an earlier `<= o` draft that neither backend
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
  const s3 = s2.applySplice([pid("b", 2)], [], pid("del", 0), "doc-start", []); // tombstone the "heading" marker
  expect(s3.blockAt(2)).toEqual(pid("b", 0)); // 'y' (now live offset 2) skips the dead marker
});

// ── Task 5: replaceRun (in-place content replacement, shared across backends) ──
test.each([
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const)("replaceRun swaps one run's content in place, preserving the rest and bumping version (%s)", (_name, mk) => {
  const islandId = pid("i", 0);
  const isl = island(islandId, "table", { rows: 1 });
  const updated = island(islandId, "table", { rows: 2 });
  const s = mk([text(pid("a", 0), "ab"), isl, text(pid("a", 3), "cd")]);
  const s2 = s.replaceRun(islandId, updated);

  const runsAfter = [...s2.runs()];
  const islandAfter = runsAfter.find((r) => r.kind === "island");
  expect(islandAfter).toEqual(updated);
  // other runs unchanged
  expect(runsAfter.find((r) => r.kind === "text" && r.startId.agent === "a" && r.startId.counter === 0)).toEqual(text(pid("a", 0), "ab"));
  expect(runsAfter.find((r) => r.kind === "text" && r.startId.agent === "a" && r.startId.counter === 3)).toEqual(text(pid("a", 3), "cd"));

  // position count unchanged (live and full)
  expect(s2.liveLength()).toBe(s.liveLength());
  expect(s2.fullLength()).toBe(s.fullLength());

  // version bumped on every chunk that changed (at least one did)
  const before = [...s.chunks()];
  const after = [...s2.chunks()];
  const anyBumped = after.some((c, i) => c.version !== before[i]!.version);
  expect(anyBumped).toBe(true);

  // old store unchanged (immutability)
  expect([...s.runs()].find((r) => r.kind === "island")).toEqual(isl);
});

test.each([
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const)("replaceRun throws when the id is not found (%s)", (_name, mk) => {
  const s = mk([text(pid("a", 0), "ab")]);
  expect(() => s.replaceRun(pid("nope", 0), island(pid("nope", 0), "table", {}))).toThrow(/replaceRun/);
});

test.each([
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const)("replaceRun throws when the target is a text run (%s)", (_name, mk) => {
  const s = mk([text(pid("a", 0), "ab")]);
  expect(() => s.replaceRun(pid("a", 0), island(pid("a", 0), "table", {}))).toThrow(/text run/);
});

test.each([
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const)("replaceRun throws when newRun's id differs from the replaced run's id (%s)", (_name, mk) => {
  const islandId = pid("i", 0);
  const s = mk([island(islandId, "table", {})]);
  expect(() => s.replaceRun(islandId, island(pid("i", 1), "table", {}))).toThrow(/id/);
});
