import { expect, test } from "vitest";
import { apply, doc, marker, pid, text, type PositionId } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { project } from "@zettel/test-islands/bound";
import type { ChildNode, ProjTree } from "./tree.js";

const defaultSchema = schemaOf(kit);

// The containment invariant, stated as an executable oracle:
//
//   Every node in a projected tree satisfies the default schema's nesting with
//   respect to its parent, ROOT INCLUDED — even when the document does not.
//
// Today `list-item` is the only block type root cannot contain, so every
// violation below reads `root > list-item`. The oracle is written against
// the schema itself rather than that one string, so it keeps its teeth if the
// vocabulary grows.
const canContain = (parentType: string, childType: string): boolean =>
  defaultSchema.canContain(parentType, childType);

const violations = (tree: ProjTree): string[] => {
  const out: string[] = [];
  const walk = (parentType: string, nodes: readonly ChildNode[]): void => {
    for (const n of nodes) {
      if (!canContain(parentType, n.blockType)) out.push(`${parentType} > ${n.blockType}`);
      walk(n.blockType, n.children);
    }
  };
  walk("root", tree.children);
  return out;
};

// Tombstone `ids` in `d` — the gesture that strands children (a `zettel revise`
// against a container handle deletes exactly the marker position).
const tombstone = (d: Parameters<typeof project>[0], ...ids: PositionId[]) =>
  apply(d, { ops: [{ op: "splice", deleteIds: ids, livenessId: pid("t", 900) }], meta: { origin: "t", peer: "t" } });

// ---------------------------------------------------------------------------
// The four-case table. Cases 2-4 are the ones that killed the two designs that
// did not ship: case 2 killed "re-type root-invalid blocks to paragraph" (the
// re-type silently invalidates the block's OWN children, `paragraph > list`),
// and cases 3-4 killed the orphan-scoped shadow (the defect reaches root via
// cycle and invalid-nesting too, with no absent parent anywhere).
// ---------------------------------------------------------------------------

test("case 1: a bare orphaned list-item is contained, not left at root", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  expect(violations(project(d))).toEqual([]);
});

test("case 2: an orphaned list-item WITH a live sub-list child stays contained", () => {
  // The case that killed re-typing: `list-item` may contain `list`, `paragraph`
  // may not. Any repair that rewrites the parent's TYPE breaks its children.
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "parent item"),
    marker(pid("a", 2), "list", {}, pid("a", 0)),
    marker(pid("a", 3), "list-item", {}, pid("a", 2)), text(pid("a", 4), "nested"),
  );
  const tree = project(d);
  expect(violations(tree)).toEqual([]);
  // and the sub-list must still hang off the ITEM, not be flattened away
  const shadow = tree.children[0]!;
  expect(shadow.kind).toBe("shadow");
  const item = shadow.children[0]!;
  expect(item.blockType).toBe("list-item");
  expect(item.children.map((c) => c.blockType)).toEqual(["list"]);
});

test("case 3: a cycle of two list-items is contained (no absent parent at all)", () => {
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)), text(pid("a", 2), "x"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 3), "y"),
  );
  expect(violations(project(d))).toEqual([]);
});

test("case 4: a list-item invalidly nested under a paragraph is contained", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "para"),
    marker(pid("a", 2), "list-item", {}, pid("a", 0)), text(pid("a", 3), "item"),
  );
  expect(violations(project(d))).toEqual([]);
});

// ---------------------------------------------------------------------------
// Type recovery — the defect's actual fix, and the demonstration that the
// reading can see THROUGH a tombstone. Asserted specifically: not "renders as
// a list" but "recovers `ordered-list` from the dead marker, and all the
// stranded siblings share ONE container".
// ---------------------------------------------------------------------------

test("type recovery: a tombstoned ordered-list parent is recovered as ordered-list, not a generic list", () => {
  const listId = pid("julian", 3888);
  let d = doc(
    marker(listId, "ordered-list"),
    marker(pid("a", 1), "list-item", {}, listId), text(pid("a", 2), "one"),
    marker(pid("a", 3), "list-item", {}, listId), text(pid("a", 4), "two"),
  );
  d = tombstone(d, listId); // the `revise` gesture's damage, reproduced

  const tree = project(d);
  expect(violations(tree)).toEqual([]);
  expect(tree.children).toHaveLength(1); // ONE container, not one per item
  const shadow = tree.children[0]!;
  expect(shadow.kind).toBe("shadow");
  expect(shadow.blockType).toBe("ordered-list"); // recovered THROUGH the tombstone
  expect(shadow.children).toHaveLength(2);
});

test("type recovery: six stranded siblings share exactly one container, in document order", () => {
  const listId = pid("julian", 3888);
  const items = [0, 1, 2, 3, 4, 5];
  let d = doc(
    marker(listId, "ordered-list"),
    ...items.flatMap((i) => [
      marker(pid("a", 10 + i * 2), "list-item", {}, listId),
      text(pid("a", 11 + i * 2), `item ${i + 1}`),
    ]),
  );
  d = tombstone(d, listId);

  const tree = project(d);
  expect(tree.children).toHaveLength(1);
  const shadow = tree.children[0]!;
  expect(shadow.blockType).toBe("ordered-list");
  expect(shadow.children).toHaveLength(6);
  expect(shadow.children.map((c) => (c.inline[0] as { text: string }).text))
    .toEqual(["item 1", "item 2", "item 3", "item 4", "item 5", "item 6"]);
});

test("type recovery falls back to an unordered list when the dead parent cannot contain the child", () => {
  // A tombstoned PARAGRAPH parent carries no usable container evidence
  // (`paragraph` may not contain `list-item`), so the reading uses the child's
  // default container rather than inventing a `paragraph` wrapper.
  const paraId = pid("a", 0);
  let d = doc(
    marker(paraId, "paragraph"), text(pid("a", 1), "para"),
    marker(pid("a", 2), "list-item", {}, paraId), text(pid("a", 3), "item"),
  );
  d = tombstone(d, paraId, pid("a", 1));

  const tree = project(d);
  expect(violations(tree)).toEqual([]);
  const shadow = tree.children.find((c) => c.kind === "shadow")!;
  expect(shadow.blockType).toBe("list");
});

// ---------------------------------------------------------------------------
// The shadow carries no document identity. This is the property that makes
// wrong-referent use unconstructible rather than merely discouraged: there is
// no id-shaped field to hand to offsetOf/addMark or any other id-taking call.
// ---------------------------------------------------------------------------

test("a shadow container carries no id-shaped field", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const shadow = project(d).children[0]!;
  expect(shadow.kind).toBe("shadow");
  expect(Object.keys(shadow).sort()).toEqual(["blockType", "children", "kind"]);
  expect("id" in shadow).toBe(false);
});

test("a well-formed document grows no shadows", () => {
  const d = doc(
    marker(pid("a", 0), "ordered-list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"),
  );
  const tree = project(d);
  expect(violations(tree)).toEqual([]);
  expect(tree.children.every((c) => c.kind === "block")).toBe(true);
});
