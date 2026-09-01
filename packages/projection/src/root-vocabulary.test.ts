import { expect, test } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { CONTAINMENT, canContain } from "./corrections.js";
import { project } from "./project.js";

// CONTAINMENT.root is the answer to "what may a document contain at top level". It is read
// by the serializer, the input rules, and — since ADR 025 — the shadow-container enclosure
// predicate, which is what exposed `marginalia` as MISSING from it: the predicate asked
// "can root contain this?" of every root block on the live roadmap record and reported
// `root > marginalia`.
//
// The absence was harmless (enclosure keys on "is a container known for this type", so an
// undeclared type is left where it is rather than wrapped in an invented one) but it was
// harmless by luck. These tests make the row DELIBERATE: adding a block type that can live
// at root without declaring it here is now a test failure, not a silent gap discovered
// months later by an unrelated feature.

test("root's declared vocabulary is exactly this set", () => {
  // Change this list only when root genuinely gains or loses a type — and when you do,
  // check every consumer of CONTAINMENT.root, not just the one that sent you here.
  expect([...CONTAINMENT["root"]!].sort()).toEqual([
    "blockquote", "code", "details", "heading", "heading-2", "heading-3",
    "list", "marginalia", "ordered-list", "paragraph",
  ]);
});

// `"marginalia"` is spelled literally here rather than imported: @zettel/marginalia
// depends on @zettel/projection, so importing its MARGINALIA constant down here would
// invert the dependency. The paired assertion that the constant MATCHES this string lives
// in @zettel/marginalia, which may legitimately look up the stack (comments.test.ts).
const MARGINALIA = "marginalia";

test("marginalia is declared root-containable", () => {
  // The regression this pins: @zettel/marginalia mints a MARGINALIA marker at top level
  // (comments.ts's ensureMarginalia), so a record with any comment thread has one. It IS a
  // legitimate root block and must be declared as such.
  expect(canContain("root", MARGINALIA)).toBe(true);
});

test("a record with a marginalia region grows no shadow container", () => {
  // The end-to-end statement of the above: a perfectly ordinary commented record must not
  // be treated as containment damage by the reading.
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "body"),
    marker(pid("a", 2), MARGINALIA),
  );
  const tree = project(d);
  expect(tree.children.every((c) => c.kind === "block")).toBe(true);
  expect(tree.children.map((c) => c.blockType)).toEqual(["paragraph", MARGINALIA]);
});

test("every declared root type is genuinely root-containable", () => {
  // Guards the row against a typo'd entry that silently never matches.
  for (const t of CONTAINMENT["root"]!) expect(canContain("root", t)).toBe(true);
});
