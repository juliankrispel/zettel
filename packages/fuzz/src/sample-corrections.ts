// Slice 5 / Task 7: correction-reasonableness sampler.
//
// Builds ~20 deliberately weird, HAND-BUILT documents (not fuzzed) -- one per
// correction category from Slices 3-4 -- and prints, for each: a label, the
// materialized string, a compact rendering of the projected tree, and any
// undoable repair transactions `corrections(doc)` surfaces. This is read by a
// human (see docs/correction-verdict.md) to judge whether the corrected
// rendering is *reasonable*, not merely non-throwing.
//
// Run: pnpm exec tsx packages/fuzz/src/sample-corrections.ts

import {
  pid, text, marker, doc, tx, apply, spliceAt, turnInto, indent,
  materialize,
} from "@zettel/model";
import { tableIsland, cellKey } from "@zettel/test-islands";
import type { Doc, PositionId } from "@zettel/model";
import { addMark, project } from "@zettel/test-islands/bound";
import { corrections } from "./repairs.js";
import type { BlockNode, ChildNode, ProjTree } from "@zettel/projection";

const idStr = (p: PositionId): string => `${p.peer}:${p.counter}`;

const inlineText = (b: BlockNode): string => b.inline.map((i) => (i.kind === "text" ? i.text : `<${i.kind}>`)).join("");

const treeLines = (b: ChildNode, depth: number): string[] => {
  const indentStr = "  ".repeat(depth);
  // A shadow is printed WITHOUT an id column — it has none, and inventing one here would
  // be the first step back toward a lookalike identity.
  const own = b.kind === "shadow"
    ? `${indentStr}- ${b.blockType} [shadow]`
    : `${indentStr}- ${b.blockType} [${idStr(b.id)}]${inlineText(b) ? ` "${inlineText(b)}"` : ""}`;
  return [own, ...b.children.flatMap((c) => treeLines(c, depth + 1))];
};

const formatTree = (t: ProjTree): string => {
  if (t.children.length === 0) return "  (no blocks)";
  return t.children.flatMap((b) => treeLines(b, 0)).join("\n");
};

const formatRepairs = (d: Doc): string => {
  const reps = corrections(d);
  if (reps.length === 0) return "  (none)";
  return reps.map((r) => `  - ${r.reason} @ ${idStr(r.markerId)}`).join("\n");
};

let n = 0;
const section = (label: string, d: Doc): void => {
  n += 1;
  console.log(`\n${"=".repeat(72)}`);
  console.log(`${n}. ${label}`);
  console.log("-".repeat(72));
  console.log(`materialize: ${JSON.stringify(materialize(d))}`);
  console.log("projected tree:");
  console.log(formatTree(project(d)));
  console.log("corrections(doc):");
  console.log(formatRepairs(d));
};

// ---------------------------------------------------------------------------
// 1-2. empty-document
// ---------------------------------------------------------------------------

section("empty-document: never had any content", doc());

{
  const withContent = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "gone"));
  const allDeleted = apply(withContent, tx({ origin: "t", peer: "t" }, spliceAt(withContent, 0, 5, undefined, undefined, undefined, pid("t", 900))));
  section("empty-document: had content, all of it deleted (tombstoned)", allDeleted);
}

// ---------------------------------------------------------------------------
// 3-4. orphaned-parent
// ---------------------------------------------------------------------------

section(
  "orphaned-parent: marker's parent id never existed in this doc",
  doc(marker(pid("a", 0), "list-item", {}, pid("ghost", 9)), text(pid("a", 1), "x")),
);

{
  const base = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "child"),
  );
  const listDeleted = apply(base, tx({ origin: "t", peer: "t" }, spliceAt(base, 0, 1, undefined, undefined, undefined, pid("t", 900)))); // delete the "list" marker itself
  section(
    "orphaned-parent: parent WAS valid but was later deleted (tombstoned) -- child re-homes to root",
    listDeleted,
  );
}

// ---------------------------------------------------------------------------
// 5-7. cycle
// ---------------------------------------------------------------------------

section(
  "cycle: two markers mutually parented to each other",
  doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "x"),
  ),
);

section(
  "cycle: three-marker cycle (A->B->C->A)",
  doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 2)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    marker(pid("a", 2), "list-item", {}, pid("a", 1)),
    text(pid("a", 3), "x"),
  ),
);

section(
  "cycle: marker parented to itself",
  doc(marker(pid("a", 0), "list-item", {}, pid("a", 0)), text(pid("a", 1), "x")),
);

// ---------------------------------------------------------------------------
// 8-10. invalid-nesting
// ---------------------------------------------------------------------------

section(
  "invalid-nesting: heading parented under a paragraph (paragraph is a leaf)",
  doc(marker(pid("a", 0), "paragraph"), marker(pid("a", 1), "heading", {}, pid("a", 0)), text(pid("a", 2), "x")),
);

section(
  "invalid-nesting: list-item parented directly under a blockquote (blockquote allows paragraph/heading/list, not list-item)",
  doc(marker(pid("a", 0), "blockquote"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x")),
);

{
  // list(a0) -> list-item(a1) -> paragraph(a2, VALID) -> list(a3, INVALID: paragraph is a leaf)
  // Note: list-item(a1) *could* validly contain a "list" child directly -- a nearest-valid-
  // ancestor strategy would re-home a3 under a1. The actual correction promotes it straight to root.
  const d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    marker(pid("a", 2), "paragraph", {}, pid("a", 1)),
    marker(pid("a", 3), "list", {}, pid("a", 2)),
    marker(pid("a", 4), "list-item", {}, pid("a", 3)),
    text(pid("a", 5), "deep"),
  );
  section(
    "invalid-nesting (deep): invalid marker several levels down, WITH a valid grandparent nearby -- entire subtree jumps to root, not to the nearest valid ancestor",
    d,
  );
}

// ---------------------------------------------------------------------------
// 11. marker-inside-island-slot
// ---------------------------------------------------------------------------

{
  const rowId = pid("r", 0);
  const colId = pid("c", 0);
  const cellDoc = doc(marker(pid("cell", 0), "list-item", {}, pid("ghost", 9)), text(pid("cell", 1), "hi"));
  const table = tableIsland(pid("tbl", 0), [rowId], [colId], { [cellKey(rowId, colId)]: cellDoc });
  const d = doc(marker(pid("a", 0), "paragraph"), table);
  section(
    "marker-inside-island-slot: orphaned marker inside a table cell -- project() recurses per-slot and self-corrects, and corrections() now recurses into island slots too (Task 2), emitting a path-scoped repair",
    d,
  );
}

// ---------------------------------------------------------------------------
// 12-13. concurrent block-property edits
// ---------------------------------------------------------------------------

{
  const base = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"));
  const t1 = tx({ origin: "alice", peer: "alice" }, turnInto(base, pid("a", 0), "heading", pid("alice", 5)));
  const t2 = tx({ origin: "bob", peer: "bob" }, turnInto(base, pid("a", 0), "blockquote", pid("bob", 3)));
  const orderAB = apply(apply(base, t1), t2);
  const orderBA = apply(apply(base, t2), t1);
  section("concurrent block-property edit: two peers concurrently turnInto() the same marker to different types (order alice-then-bob)", orderAB);
  section("concurrent block-property edit: SAME as above, order bob-then-alice -- must converge to the identical result", orderBA);
}

{
  const base = doc(
    marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    marker(pid("a", 2), "blockquote"),
    marker(pid("a", 3), "paragraph"), text(pid("a", 4), "p"),
  );
  const t1 = tx({ origin: "alice", peer: "alice" }, indent(base, pid("a", 3), pid("a", 1), pid("alice", 9)));
  const t2 = tx({ origin: "bob", peer: "bob" }, indent(base, pid("a", 3), pid("a", 2), pid("bob", 2)));
  const orderAB = apply(apply(base, t1), t2);
  section("concurrent block-property edit: two peers concurrently indent() the same marker under two different (both valid) parents", orderAB);
}

// ---------------------------------------------------------------------------
// 14. deleted-then-reanchored content
// ---------------------------------------------------------------------------

{
  let d: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  // bold covers "ell" (doc offsets 2..5 = chars at text-index 1..4)
  d = apply(d, tx({ origin: "t", peer: "t" }, addMark(d, 2, 5, "bold", pid("t", 0), true)));
  section("deleted-then-reanchored (before): bold mark spans \"ell\" inside \"hello\"", d);
  // delete "ell" entirely -- both mark endpoints land on tombstoned positions
  d = apply(d, tx({ origin: "t2", peer: "t2" }, spliceAt(d, 2, 3, undefined, undefined, undefined, pid("t2", 900))));
  section("deleted-then-reanchored (after delete): the bolded span is deleted -- mark collapses to an exact empty point, doesn't corrupt neighbours", d);
  // insert new text right at the collapse point
  d = apply(d, tx({ origin: "t3", peer: "t3" }, spliceAt(d, 2, 0, [text(pid("t3", 0), "XYZ")])));
  section("deleted-then-reanchored (after reinsert): new text at the tombstone's collapse point -- inherits the (expanding) bold mark", d);
}

// ---------------------------------------------------------------------------
// 15-16. corrections() reliability bugs found while sampling
// ---------------------------------------------------------------------------

{
  const d0 = doc(marker(pid("a", 0), "list-item", {}, pid("ghost", 9)), text(pid("a", 1), "x"));
  const d = apply(d0, tx({ origin: "t", peer: "t" }, spliceAt(d0, 0, 1, undefined, undefined, undefined, pid("t", 900)))); // delete the orphaned marker itself
  section(
    "corrections() (fixed in Slice 5): a deleted (tombstoned) marker produces NO phantom repair",
    d,
  );
}

{
  // list(a0) -> list-item(a1, parent a0) -- [5 tombstoned filler positions] -- heading(a7), then
  // heading gets indent()ed under the list-item via a mark op (invalid: list-item can't contain heading).
  let d: Doc = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "XXXXX"),
    marker(pid("a", 7), "heading"),
    text(pid("a", 8), "y"),
  );
  d = apply(d, tx({ origin: "t", peer: "t" }, spliceAt(d, 2, 5, undefined, undefined, undefined, pid("t", 900)))); // tombstone the filler
  d = apply(d, tx({ origin: "t2", peer: "t2" }, indent(d, pid("a", 7), pid("a", 1), pid("t2", 0))));
  section(
    "corrections() (fixed in Slice 5): invalid-nesting behind a tombstone is now correctly reported (repairs.ts skips dead runs)",
    d,
  );
}

// ---------------------------------------------------------------------------
// 17. compound: several weirdness categories stacked in one doc
// ---------------------------------------------------------------------------

{
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("ghost", 1)), // orphaned
    text(pid("a", 1), "one"),
    marker(pid("a", 2), "heading", {}, pid("a", 0)), // invalid-nesting (a0 is a list-item, corrected to root itself; a2's parent a0 still resolves independently)
    text(pid("a", 3), "two"),
    marker(pid("a", 4), "list-item", {}, pid("a", 5)),
    marker(pid("a", 5), "list-item", {}, pid("a", 4)), // 2-cycle
    text(pid("a", 6), "three"),
  );
  section("compound: orphaned-parent + invalid-nesting + cycle all in one document -- still totals to a fully rendered tree", d);
}

console.log(`\n${"=".repeat(72)}`);
console.log(`${n} sample documents printed.`);
