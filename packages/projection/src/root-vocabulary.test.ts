import { expect, test } from "vitest";
import { doc, marker, pid, ROOT, text } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { project } from "@zettel/test-islands/bound";

const defaultSchema = schemaOf(kit);

// The default schema's root row is the answer to "what may a document contain at top level". It is read
// by the serializer, the input rules, and the shadow-container enclosure
// predicate. These tests make the row DELIBERATE: adding a block type that can live at root
// without declaring it here is a test failure, not a silent gap discovered months later by an
// unrelated feature.

test("root's declared vocabulary is exactly this set", () => {
  // Change this list only when root genuinely gains or loses a type — and when you do,
  // check every consumer of the root row, not just the one that sent you here.
  expect([...defaultSchema.data.root].sort()).toEqual([
    "blockquote", "code", "details", "heading", "heading-2", "heading-3",
    "list", "ordered-list", "paragraph",
  ]);
});

test("a root-level block of an undeclared type is left in place and grows no shadow container", () => {
  // A block type outside the root row is not damage: the reading must not wrap it in an
  // invented container (shadowTypeFor returns undefined for it).
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "body"),
    marker(pid("a", 2), "aside"),
  );
  const tree = project(d);
  expect(tree.children.every((c) => c.kind === "block")).toBe(true);
  expect(tree.children.map((c) => c.blockType)).toEqual(["paragraph", "aside"]);
});

test("every declared root type is genuinely root-containable", () => {
  // Guards the row against a typo'd entry that silently never matches.
  for (const t of defaultSchema.data.root) expect(defaultSchema.canContain(ROOT, t)).toBe(true);
});
