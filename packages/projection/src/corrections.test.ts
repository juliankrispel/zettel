// M2.5 Task 3 — the containment vocabulary grows two block types: `ordered-list` (a peer of
// `list`, taking the same `list-item` children) and `code` (a LEAF that holds its own
// newlines, shape A). Pinned through `corrections()` rather than only against the table,
// because the table alone cannot show whether a rule is enforced: see the root note below.
import { expect, test } from "vitest";
import { pid, marker, text, doc, ROOT } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { corrections, project } from "@zettel/test-islands/bound";

const defaultSchema = schemaOf(kit);

test("an ordered-list containing list-items needs no correction", () => {
  const ol = pid("a", 0);
  const d = doc(
    marker(ol, "ordered-list"),
    marker(pid("a", 1), "list-item", {}, ol),
    text(pid("a", 2), "first"),
  );
  expect(corrections(d)).toEqual([]);
});

test("an ordered-list nests one level inside a list-item, like a bullet list", () => {
  const ol = pid("a", 0), li = pid("a", 1), inner = pid("a", 2);
  const d = doc(
    marker(ol, "ordered-list"),
    marker(li, "list-item", {}, ol),
    text(pid("a", 3), "outer"),
    marker(inner, "ordered-list", {}, li),
    marker(pid("a", 4), "list-item", {}, inner),
    text(pid("a", 5), "nested"),
  );
  expect(corrections(d)).toEqual([]);
});

test("a code block is legal inside a list-item", () => {
  const l = pid("a", 0), li = pid("a", 1);
  const d = doc(
    marker(l, "list"),
    marker(li, "list-item", {}, l),
    text(pid("a", 2), "step one:"),
    marker(pid("a", 3), "code", { lang: "ts" }, li),
    text(pid("a", 4), "const x = 1\nconst y = 2"),
  );
  expect(corrections(d)).toEqual([]);
});

test("a heading-3 is legal inside a list-item", () => {
  const l = pid("a", 0), li = pid("a", 1);
  const d = doc(
    marker(l, "list"),
    marker(li, "list-item", {}, l),
    marker(pid("a", 2), "heading-3", {}, li),
    text(pid("a", 3), "Minor"),
  );
  expect(corrections(d)).toEqual([]);
});

test("a blockquote may hold an ordered list", () => {
  const bq = pid("a", 0), ol = pid("a", 1);
  const d = doc(
    marker(bq, "blockquote"),
    marker(ol, "ordered-list", {}, bq),
    marker(pid("a", 2), "list-item", {}, ol),
    text(pid("a", 3), "quoted"),
  );
  expect(corrections(d)).toEqual([]);
});

test("code is a LEAF: a block parented under it is corrected to root", () => {
  // Passes before Task 3 as well as after (an absent key already means "contains
  // nothing") — kept as the pin that stops a later slice giving `code` children
  // without deciding what a nested block inside a literal fence would even mean.
  const c = pid("a", 0);
  const d = doc(
    marker(c, "code"),
    text(pid("a", 1), "x"),
    marker(pid("a", 2), "paragraph", {}, c),
    text(pid("a", 3), "y"),
  );
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("invalid-nesting");
});

test("the declared root vocabulary carries both new types", () => {
  // A TABLE-SHAPE pin, deliberately weaker than the ones above: the schema's root row
  // is never read by `resolveParentDetailed` — a block with no parent returns early
  // with reason "none", so root membership is declared vocabulary, not enforcement.
  // It is pinned because the serializer and the input rules read this list as the
  // answer to "what may a document contain", and a silently-missing entry there is a
  // gap no correction test can catch.
  expect(defaultSchema.data.root).toContain("ordered-list");
  expect(defaultSchema.data.root).toContain("code");
  expect(defaultSchema.data.root).toContain("heading-3");
  expect(defaultSchema.data.blocks["ordered-list"]!.contains).toEqual(["list-item"]);
  // a leaf contains no blocks
  for (const type of Object.keys(defaultSchema.data.blocks)) expect([type, defaultSchema.canContain("code", type)]).toEqual([type, false]);
});

test("a marginalia block is an unknown type: it is not a valid child of root by name", () => {
  expect(defaultSchema.canContain(ROOT, "marginalia")).toBe(defaultSchema.canContain(ROOT, "no-such-type"));
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "body"), marker(pid("a", 2), "marginalia"));
  expect(() => project(d)).not.toThrow();
});
