import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker } from "./fixtures.js";
import { arrayStore } from "./array-store.js";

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
