import { expect, test } from "vitest";
import { doc, marker, text, pid, serialize, deserialize } from "@zettel/model";
import { sameDocument } from "./same-document.js";

const para = (t: string, at = 1) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", at), t));

test("a document is the same as itself", () => {
  expect(sameDocument(para("hello"), para("hello"))).toBeNull();
});

test("differently-grouped runs are the SAME document — the case a byte gate got wrong", () => {
  // This is the `meki` finding in miniature: identical characters, different run boundaries.
  const split = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hel"), text(pid("a", 4), "lo"));
  const whole = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  expect(sameDocument(split, whole)).toBeNull();
});

test("different characters are named, not merely reported unequal", () => {
  const reason = sameDocument(para("hello"), para("hellp"));
  expect(reason).not.toBeNull();
  expect(reason).toMatch(/character/);
});

test("the same text under different identities is NOT the same document", () => {
  // The failure a text comparison cannot see: same reading, different characters.
  const byA = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  const byB = doc(marker(pid("a", 0), "paragraph"), text(pid("b", 1), "hello"));
  expect(sameDocument(byA, byB)).toMatch(/character 1 differs/);
});

test("a differing character count is reported before anything else", () => {
  expect(sameDocument(para("hello"), para("hello there"))).toMatch(/character count differs/);
});

test("ROW 173: canonical serialization and sameDocument agree", () => {
  // The real gate on row 173 staying true. If serialize ever becomes path-dependent again, two
  // documents will compare same here and differ in bytes, and this fails.
  const split = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hel"), text(pid("a", 4), "lo"));
  const whole = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  expect(sameDocument(split, whole)).toBeNull();
  expect(serialize(split)).toBe(serialize(whole));

  const different = para("hellp");
  expect(sameDocument(split, different)).not.toBeNull();
  expect(serialize(split)).not.toBe(serialize(different));
});

test("a round trip through serialize is the same document", () => {
  const d = para("hello");
  expect(sameDocument(d, deserialize(serialize(d)))).toBeNull();
});
