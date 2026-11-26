import { expect, test } from "vitest";
import { CONTAINMENT, canContain } from "./corrections.js";

// CONTAINMENT.root is the answer to "what may a document contain at top level". It is read
// by the serializer, the input rules, and — since ADR 025 — the shadow-container enclosure
// predicate. These tests make the row DELIBERATE: adding a block type that can live at root
// without declaring it here is a test failure, not a silent gap discovered months later by an
// unrelated feature.

test("root's declared vocabulary is exactly this set", () => {
  // Change this list only when root genuinely gains or loses a type — and when you do,
  // check every consumer of CONTAINMENT.root, not just the one that sent you here.
  expect([...CONTAINMENT["root"]!].sort()).toEqual([
    "blockquote", "code", "details", "heading", "heading-2", "heading-3",
    "list", "ordered-list", "paragraph",
  ]);
});

test("every declared root type is genuinely root-containable", () => {
  // Guards the row against a typo'd entry that silently never matches.
  for (const t of CONTAINMENT["root"]!) expect(canContain("root", t)).toBe(true);
});
