import { expect, test } from "vitest";
import {
  pid, text, marker, doc, sumTree, apply, tx, spliceAt, indent, turnInto, addMark,
  resolveAnchor, attributesAt, emptyHistory, commit, undo, createAllocator,
  type Doc, type PositionId,
} from "@zettel/model";
import { project, projector, type BlockNode, type ChildNode, type ProjTree } from "@zettel/projection";
import { rootBlocks } from "@zettel/projection";

// Task 9 (§F) — named regressions pinning the undo-slice behaviors that were the
// whole point of the slice: (a) a corrected-parent adoption undone must not perturb
// an unrelated subtree's projected identity, and (b) an expanding mark's boundary
// growth from an insert must undo back to the EXACT pre-insert anchors/attrs (ADR
// 002). Both build their undo tx the REAL way — commit to a `History`, then call
// `undo` — never a hand-rolled inverse (mirrors arbitraries.ts's `arbUndoTriple`).

const eq = (a: unknown, b: unknown): void => expect(JSON.stringify(a)).toBe(JSON.stringify(b));

// Recursively locate the BlockNode with `id` anywhere in the forest (mirrors the
// helper in projection-incremental.test.ts — not exported, so duplicated here).
const findNode = (t: { readonly children: readonly ChildNode[] }, id: PositionId): BlockNode | undefined => {
  for (const c of t.children) {
    // A shadow has no id of its own; recurse straight through it to the real blocks.
    if (c.kind === "shadow") { const f = findNode(c, id); if (f) return f; continue; }
    if (c.id.agent === id.agent && c.id.counter === id.counter) return c;
    const f = findNode(c, id);
    if (f) return f;
  }
  return undefined;
};
// "Promoted to root" in the sense these tests mean it: at the TOP LEVEL of the reading.
// A root-promoted `list-item` may not LIVE at root (CONTAINMENT), so the reading encloses
// it in a shadow container — the block is still root-promoted, and a shadow is a repair,
// not a parent, so this looks straight through one.
const isRootChild = (t: ProjTree, id: PositionId): boolean =>
  t.children.some((c) =>
    c.kind === "shadow"
      ? c.children.some((b) => b.id.agent === id.agent && b.id.counter === id.counter)
      : c.id.agent === id.agent && c.id.counter === id.counter);

test("adoption-flip: undoing an indent that adopts an unparented marker B under A leaves C's subtree === (untouched by a concurrent edit near C)", () => {
  const A = pid("blk", 0), B = pid("blk", 1), C = pid("blk", 2);
  // Three root-level blocks, each filling its own 64-position leaf (marker + 63
  // chars) so their chunks never straddle — the clean per-block separation the
  // reference-identity check below depends on (same fixture shape as the route-C
  // tests in projection-incremental.test.ts).
  let d: Doc = {
    store: sumTree([
      marker(A, "list"), text(pid("at", 0), "a".repeat(63)),
      marker(B, "list-item"), text(pid("bt", 0), "b".repeat(63)), // B: no declared parent — an orphan/unparented root block
      marker(C, "paragraph"), text(pid("ct", 0), "c".repeat(63)), // C: unrelated root block
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  const p = projector();
  eq(p.project(d), project(d)); // cold start warms the caches
  expect(isRootChild(project(d), B)).toBe(true); // B starts unparented (at root)

  // The local edit: agent "me" adopts B under A via indent — this is the
  // orphan-adoption the regression undoes. The op id's AGENT must be "me" (same as
  // the acting/History agent): pidCompare is agent-name-first, so undo's
  // same-agent-LWW-dominance guarantee — here driven by the explicit shared `alloc`
  // (createAllocator("me", 1_000_000), seeded far past any op counter in this test)
  // passed into History.undo below — only outranks an op sharing this agent's name;
  // a differently-NAMED id (even an unrelated mnemonic string) can outrank "me" on
  // agent-lexicographic order alone, regardless of counter/recency.
  let h = emptyHistory("me");
  const alloc = createAllocator("me", 1_000_000);
  const adoptTx = tx({ origin: "me", agent: "me" }, indent(d, B, A, pid("me", 20)));
  const beforeAdopt = d;
  d = apply(d, adoptTx);
  h = commit(h, adoptTx, beforeAdopt);
  const treeAfterAdopt = p.project(d);
  eq(treeAfterAdopt, project(d));
  expect(isRootChild(treeAfterAdopt, B)).toBe(false); // B now nested under A
  expect(findNode(treeAfterAdopt, A)!.children.some((c) => c.id.agent === B.agent && c.id.counter === B.counter)).toBe(true);

  // A concurrent, UNRELATED edit near C — from a different agent, never committed
  // to "me"'s History (simulating a remote peer's op arriving in between).
  const remoteTx = tx({ origin: "peer", agent: "peer" }, turnInto(d, C, "heading", pid("peer", 0)));
  d = apply(d, remoteTx);
  const treeBoth = p.project(d);
  eq(treeBoth, project(d));
  const cBefore = findNode(treeBoth, C);
  expect(cBefore).toBeDefined();
  expect(cBefore!.blockType).toBe("heading"); // the remote edit landed

  // commit+undo the edit that created B's orphan-adoption. The counter-op is the
  // REAL engine output (a "parent" mark counter-op), obtained via History.undo —
  // never hand-authored.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  const treeAfterUndo = p.project(d);
  eq(treeAfterUndo, project(d)); // bit-identical to the pure oracle

  // B's neighbourhood: reparented back to root (the adoption is undone).
  expect(isRootChild(treeAfterUndo, B)).toBe(true);
  expect(findNode(treeAfterUndo, A)!.children.some((c) => c.id.agent === B.agent && c.id.counter === B.counter)).toBe(false);
  // A/B elsewhere unmoved: their own blockType/inline is untouched by the undo.
  expect(findNode(treeAfterUndo, A)!.blockType).toBe("list");
  expect(findNode(treeAfterUndo, B)!.blockType).toBe("list-item");

  // The CONFINEMENT claim: C's subtree — entirely outside B's neighbourhood, and
  // already touched by the unrelated concurrent edit before the undo ran — is
  // reference-identical (===) across the undo step. A projector that rebuilt more
  // than B's neighbourhood would allocate a fresh node for C too.
  const cAfter = findNode(treeAfterUndo, C);
  expect(cAfter).toBe(cBefore);
  expect(cAfter!.blockType).toBe("heading"); // the remote edit's effect survives the undo untouched
});

test("mark-expansion-boundary: undoing an insert at an expanding mark's end boundary restores the exact pre-insert anchors and attrs (ADR 002)", () => {
  let d: Doc = doc(text(pid("base", 0), "abcdef"));
  let h = emptyHistory("me");
  const alloc = createAllocator("me", 1_000_000);

  // Bold "bcd" (offsets 1..4) with the DEFAULT (expanding) mark config: start binds
  // `after`, end binds `before` — the config that makes an insert exactly at the
  // end boundary get absorbed into the mark.
  const boldChange = addMark(d, 1, 4, "bold", pid("a", 10), true);
  const boldTx = tx({ origin: "me", agent: "me" }, boldChange);
  d = apply(d, boldTx);
  const preS = resolveAnchor(d, boldChange.markOp.start);
  const preE = resolveAnchor(d, boldChange.markOp.end);
  expect([preS, preE]).toEqual([1, 4]);
  const preTree = project(d); // the pre-insert oracle snapshot the undo must restore bit-for-bit

  // Insert one char AT the mark's end boundary (offset 4, immediately after 'd').
  // Expanding config absorbs it into the mark: the new char reads bold too.
  const insTx = tx({ origin: "me", agent: "me" }, spliceAt(d, 4, 0, [text(pid("me", 0), "X")]));
  const beforeInsert = d;
  d = apply(d, insTx);
  h = commit(h, insTx, beforeInsert);
  expect(resolveAnchor(d, boldChange.markOp.start)).toBe(1); // start unmoved
  expect(resolveAnchor(d, boldChange.markOp.end)).toBe(5); // end expanded past the insert
  expect(attributesAt(d, 4)["bold"]).toBe(true); // the inserted 'X' is bold (expansion)

  // commit+undo the insert — the REAL engine counter-op (a delete of the inserted id).
  ({ doc: d, history: h } = undo(h, d, alloc, 0));

  // Bit-identical to pre-insert: same resolved [start,end) AND the same projected
  // text-node attrs (ADR 002's expansion boundary is restored exactly, not just
  // approximately — ids are tombstoned in place, not re-anchored).
  expect(resolveAnchor(d, boldChange.markOp.start)).toBe(preS);
  expect(resolveAnchor(d, boldChange.markOp.end)).toBe(preE);
  eq(project(d), preTree);
});
