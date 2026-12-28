import { expect, test } from "vitest";
import { createDoc, pid, text, marker, doc, apply, tx, spliceAt, turnInto, indent, sumTree, emptyHistory, commit, createAllocator, type Doc, type Run, type PositionId } from "@zettel/model";
import { project, projector, undo } from "@zettel/test-islands/bound";
import { projectorStats } from "./projector.js";
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";
import { rootBlocks } from "./tree.js";

// Pass-3 block-sequence valve regressions. Every case asserts incremental
// projector().project(doc) is bit-identical to pure project(doc) after the op (the
// same invariant the fuzz differential enforces), PLUS the specific structural claim
// the case exists to pin: which path (fast vs fallback) ran, how many blocks were
// rebuilt, and — for the turnInto trap — that the rebuild reads CURRENT chunk data.

const eq = (a: unknown, b: unknown): void => expect(JSON.stringify(a)).toBe(JSON.stringify(b));
const meta = { origin: "t", peer: "a" } as const;
// A backspace keystroke — delete one live char. A delete only TOMBSTONES the
// position (the leaf's FULL length, which counts tombstones toward LEAF_TARGET, is
// unchanged), so the store never splits/merges a leaf: the chunk-id set is stable
// and the chunk's block shape is unchanged, so this must stay on the fast path.
// (A delete+insert would instead grow the leaf's full length and can force a split.)
const backspace = (d: Doc, offset: number): Doc =>
  apply(d, tx(meta, spliceAt(d, offset, 1, undefined, undefined, undefined, pid("del", offset))));

test("multi-chunk-block text edit: fast path re-merges inline across ALL provenance chunks", () => {
  const p = projector();
  // One paragraph block whose 200 chars span ~4 leaves (LEAF_TARGET=64), so it is
  // fed by several chunks. Offset 100 lands in a NON-starting chunk of the block.
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200))]));
  eq(p.project(d), project(d)); // cold start → fallback builds the caches

  d = backspace(d, 100);
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // shape unchanged (no marker moved) → fast path
  expect(projectorStats(p).blockRecomputes()).toBe(1); // only the one spanning block re-assembled
  // The rebuilt block's inline is the whole paragraph re-merged across the seam —
  // deep-equal to pure above already proves it; assert the merged text length too
  // (199 after the one-char backspace), which requires pulling ALL provenance chunks.
  const blk = projectorStats(p).assembledBlocks()[0]!;
  expect(blk.inline.map((n) => (n.kind === "text" ? n.text : "")).join("").length).toBe(199);
});

test("turnInto (fast-path marker case): shape unchanged ⇒ fast path, block renders the CURRENT type", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello")]));
  eq(p.project(d), project(d));
  expect(projectorStats(p).assembledBlocks()[0]!.blockType).toBe("paragraph");

  // turnInto appends a blockType mark on the marker — same marker id, so pieceKeys /
  // leadingEmpty are unchanged: this is the ONE marker op that stays on the fast path.
  d = apply(d, tx(meta, turnInto(d, pid("b", 0), "heading", pid("a", 0))));
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // (a) fast path taken
  expect(projectorStats(p).blockRecomputes()).toBe(1);
  // (b) CURRENT type, not the stale cached "paragraph" — fails if the rebuild copies
  // blockType from the cached AssembledBlock instead of reading the fresh RawBlock.
  expect(projectorStats(p).assembledBlocks()[0]!.blockType).toBe("heading");
});

// The four tests below took pass 3's whole-document fallback until 2026-12-10. Pass 3 now
// re-walks only the changed region, so each asserts the pass stays incremental (`false`).
test("marker inserted mid-block: shape change ⇒ region walk ⇒ the block splits in two", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")]));
  eq(p.project(d), project(d));
  expect(projectorStats(p).assembledBlocks().length).toBe(1);

  // Insert a marker in the middle of the text — a new block boundary.
  d = apply(d, tx(meta, spliceAt(d, 6, 0, [marker(pid("m", 12), "paragraph")])));
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // shape (pieceKeys) changed → region walk, not a fallback
  expect(projectorStats(p).assembledBlocks().length).toBe(2);
});

test("marker deleted: shape change ⇒ region walk ⇒ the two blocks merge", () => {
  const p = projector();
  // Two paragraph blocks; delete the SECOND marker so they merge into one.
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"), marker(pid("m", 0), "paragraph"), text(pid("m", 1), "world")]));
  eq(p.project(d), project(d));
  expect(projectorStats(p).assembledBlocks().length).toBe(2);

  d = apply(d, tx(meta, spliceAt(d, 6, 1, undefined, undefined, undefined, pid("del", 6)))); // delete marker m:0 at offset 6
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // region walk
  expect(projectorStats(p).assembledBlocks().length).toBe(1);
});

test("leading emptiness flip: text inserted before a chunk's opening marker ⇒ region walk", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello")]));
  eq(p.project(d), project(d));
  expect(projectorStats(p).assembledBlocks().length).toBe(1); // leading empty → no IMPLICIT block

  // Insert text at offset 0, before the marker: the chunk's `leading` flips
  // empty→non-empty, seeding an IMPLICIT block ahead of the marker's block.
  d = apply(d, tx(meta, spliceAt(d, 0, 0, [text(pid("a", 6), "Z")])));
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // leadingEmpty flipped → shape change → region walk
  expect(projectorStats(p).assembledBlocks().length).toBe(2);
});

test("leaf split (chunk-id set change): big insert splits a leaf ⇒ region walk patches the maps", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(60))]));
  eq(p.project(d), project(d));

  // Insert 200 chars — overflows the ~64-position leaf, forcing a store split. The
  // block sequence is unchanged (no new marker), so shape alone would NOT catch it;
  // the new chunk id (no cached shape) routes it to the region walk.
  d = apply(d, tx(meta, spliceAt(d, 30, 0, [text(pid("a", 61), "y".repeat(200))])));
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // chunk-set change → region walk
  expect(projectorStats(p).assembledBlocks().length).toBe(1);
});

test("single IMPLICIT block (no marker) then a text edit: deep-equal to pure", () => {
  const p = projector();
  let d: Doc = doc(text(pid("b", 0), "hello"));
  eq(p.project(d), project(d));
  expect(projectorStats(p).assembledBlocks().length).toBe(1);
  expect(projectorStats(p).assembledBlocks()[0]!.blockType).toBe("paragraph"); // the synthesized IMPLICIT paragraph

  d = backspace(d, 2);
  eq(p.project(d), project(d));
});

test("doc becomes empty: deep-equal to pure (forced-dirty empty projection)", () => {
  const p = projector();
  let d: Doc = doc(text(pid("b", 0), "a"));
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, spliceAt(d, 0, 1, undefined, undefined, undefined, pid("del", 0)))); // delete the one live char
  eq(p.project(d), project(d)); // empty IMPLICIT paragraph, matching pure
});

test("clean-block reference stability: an untouched block's AssembledBlock is === across a fast-path keystroke", () => {
  const p = projector();
  // Two blocks placed in DIFFERENT chunks: block1 (b:0) fills chunk 0 alone; block2
  // (b:200) lives in later chunks. Editing inside chunk 0 dirties block1 only.
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(100)), marker(pid("b", 200), "paragraph"), text(pid("b", 201), "y".repeat(100))]));
  eq(p.project(d), project(d)); // cold start → fallback

  d = backspace(d, 10); // offset 10 is in chunk 0, which feeds ONLY block1
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false);
  expect(projectorStats(p).blockRecomputes()).toBe(1);
  const block2Before = projectorStats(p).assembledBlocks()[1]!; // the untouched second block

  d = backspace(d, 12); // another keystroke in chunk 0 / block1
  eq(p.project(d), project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false);
  expect(projectorStats(p).blockRecomputes()).toBe(1); // block2 was NOT re-assembled
  expect(projectorStats(p).assembledBlocks()[1]).toBe(block2Before); // reused by reference (===)
});

// ── Pass-4 forest structural sharing (memoized BlockNode reuse) ─────────────────
//
// The projector's forest build reuses a BlockNode BY REFERENCE iff its
// AssembledBlock is reference-identical AND every child was reused. These
// regressions pin the load-bearing structural claims on top of the differential's
// bit-identity: the cycle-break case (a stale reused node would keep the
// outside block promoted), the deep re-parent identity ripple (`!==` up the
// ancestor chain, `===` on the untouched sibling subtree), the orphan rebuild, and
// the inline-only-change O(dirty+depth) allocation bound with sibling reuse.

// Recursively locate the BlockNode with `id` anywhere in the forest (by value equality
// of the PositionId, since ids are stable across passes but nodes are not).
const findNode = (t: { readonly children: readonly ChildNode[] }, id: PositionId): BlockNode | undefined => {
  for (const c of t.children) {
    // A shadow has no id of its own; recurse straight through it to the real blocks.
    if (c.kind === "shadow") { const f = findNode(c, id); if (f) return f; continue; }
    if (c.id.peer === id.peer && c.id.counter === id.counter) return c;
    const f = findNode(c, id);
    if (f) return f;
  }
  return undefined;
};
// "Promoted to root" in the sense these tests mean it: at the TOP LEVEL of the reading.
// A root-promoted `list-item` may not LIVE at root (the schema's nesting rule), so the reading encloses
// it in a shadow container — the block is still root-promoted, and a shadow is a repair,
// not a parent, so this looks straight through one.
const isRootChild = (t: ProjTree, id: PositionId): boolean =>
  t.children.some((c) =>
    c.kind === "shadow"
      ? c.children.some((b) => b.id.peer === id.peer && b.id.counter === id.counter)
      : c.id.peer === id.peer && c.id.counter === id.counter);
// marker+text runs, one block per entry — 60-char text keeps each block ~61 positions
// so SumTree (LEAF_TARGET=64) packs ~one block per leaf/chunk. That per-block chunk
// separation is what makes clean blocks' AssembledBlocks reference-stable (pass 3),
// which is the precondition pass-4 node reuse reads through.
const mkRuns = (blocks: readonly { readonly id: PositionId; readonly type: string; readonly tid: PositionId; readonly txt: string }[]): Run[] =>
  blocks.flatMap((b) => [marker(b.id, b.type), text(b.tid, b.txt)]);

test("cycle formation (A->B, B->A): deep-equal to pure, full rebuild (no stale pre-cycle subtree reused)", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1), C = pid("blk", 2);
  // Valid containment so the PRE-cycle nesting is real (A nests under B), giving the
  // memoizer a genuine cached subtree it must NOT keep once the cycle promotes both.
  let d: Doc = createDoc(sumTree([marker(A, "list-item"), text(pid("t", 0), "a".repeat(40)), marker(B, "list"), text(pid("t", 40), "b".repeat(40)), marker(C, "list-item"), text(pid("t", 80), "c".repeat(40))]));
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, indent(d, A, B, pid("m", 0)))); // A -> B (valid: list contains list-item)
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, indent(d, B, A, pid("m", 1)))); // B -> A: forms the A<->B cycle
  const tree = p.project(d);
  eq(tree, project(d)); // both A and B promoted to root, matching pure
  expect(projectorStats(p).forestRecomputes()).toBe(3); // cycle formation forces a full rebuild (every block)
  expect(isRootChild(tree, A)).toBe(true); // A no longer nested under B — promoted
  expect(isRootChild(tree, B)).toBe(true);
});

test("cycle break: the formerly-promoted OUTSIDE block returns to its correct parent (deep-equal to pure)", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1), W = pid("blk", 2);
  let d: Doc = createDoc(sumTree([marker(A, "list-item"), text(pid("t", 0), "aaaa"), marker(B, "list"), text(pid("t", 10), "bbbb"), marker(W, "list-item"), text(pid("t", 20), "wwww")]));
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, indent(d, W, B, pid("m", 0)))); // W -> B (valid: list contains list-item)
  eq(p.project(d), project(d));
  d = apply(d, tx(meta, indent(d, B, A, pid("m", 1)))); // B -> A (valid: list-item contains list)
  eq(p.project(d), project(d));
  d = apply(d, tx(meta, indent(d, A, B, pid("m", 2)))); // A -> B: forms cycle A<->B; W's chain passes through it
  const cyclic = p.project(d);
  eq(cyclic, project(d));
  expect(isRootChild(cyclic, W)).toBe(true); // ALL THREE promoted to root while the cycle stands

  d = apply(d, tx(meta, indent(d, A, "root", pid("m", 3)))); // A -> root: BREAKS the cycle
  const tree = p.project(d);
  eq(tree, project(d)); // the cycle-break case: a stale reused node would keep W at root
  // Structurally: root -> A -> B -> W. W is no longer a root child; it re-nested.
  expect(tree.children.length).toBe(1);
  // A is a `list-item` promoted to root, which root may not contain, so the reading
  // encloses it in a shadow. The nesting claim below (A -> B -> W) is what this test is
  // about and is unaffected by that enclosure.
  const top = tree.children[0]!;
  const a = top.kind === "shadow" ? top.children[0]! : top;
  expect(a.id).toEqual(A);
  expect(a.children.length).toBe(1); const b = a.children[0]!; expect(b.id).toEqual(B);
  expect(b.children.length).toBe(1); expect(b.children[0]!.id).toEqual(W);
  expect(isRootChild(tree, W)).toBe(false); // definitively NOT stranded at the stale root
  expect(projectorStats(p).forestRecomputes()).toBe(3); // cycle-break valve forced a full rebuild
});

test("deep re-parent identity ripple: every ancestor to root is a NEW node; untouched sibling subtree stays ===", () => {
  const p = projector();
  // G-chain (5 deep): G0(list) < G1(list-item) < G2(list) < G3(list-item) < G4(paragraph).
  // S-chain (untouched sibling): S0(list) < S1(list-item) < S2(paragraph).
  const G = (i: number): PositionId => pid("g", i), GT = (i: number): PositionId => pid("gt", i);
  const S = (i: number): PositionId => pid("s", i), STid = (i: number): PositionId => pid("st", i);
  const gTypes = ["list", "list-item", "list", "list-item", "paragraph"];
  const sTypes = ["list", "list-item", "paragraph"];
  // 63-char text ⇒ marker(1)+text(63) = 64 = LEAF_TARGET exactly, so every block
  // fills its OWN leaf with its marker at the leaf start (no straddling into a
  // neighbor's chunk) — the clean per-block chunk separation the reuse check needs.
  const runs = mkRuns([
    ...gTypes.map((type, i) => ({ id: G(i), type, tid: GT(i), txt: "g".repeat(63) })),
    ...sTypes.map((type, i) => ({ id: S(i), type, tid: STid(i), txt: "s".repeat(63) })),
  ]);
  let d: Doc = createDoc(sumTree(runs));
  // Build the nesting (mark ops only — positions unchanged).
  let opN = 0;
  for (let i = 1; i < gTypes.length; i++) d = apply(d, tx(meta, indent(d, G(i), G(i - 1), pid("op", opN++))));
  for (let i = 1; i < sTypes.length; i++) d = apply(d, tx(meta, indent(d, S(i), S(i - 1), pid("op", opN++))));

  const tree0 = p.project(d); // cold start populates the node cache
  eq(tree0, project(d));
  const g0 = findNode(tree0, G(0)), g1 = findNode(tree0, G(1)), g2 = findNode(tree0, G(2)), s0 = findNode(tree0, S(0));
  expect(g0 && g1 && g2 && s0).toBeTruthy();

  // Re-parent the middle block G2 to root (valid: root contains list). Its old
  // ancestors (G1, G0) lose a descendant subtree; G2 itself gets a fresh AssembledBlock.
  d = apply(d, tx(meta, indent(d, G(2), "root", pid("op", opN++))));
  const tree1 = p.project(d);
  eq(tree1, project(d));
  const g0b = findNode(tree1, G(0)), g1b = findNode(tree1, G(1)), g2b = findNode(tree1, G(2)), s0b = findNode(tree1, S(0));
  // Every ancestor up to root + the moved block itself is a NEW node identity.
  expect(g2b).not.toBe(g2);
  expect(g1b).not.toBe(g1);
  expect(g0b).not.toBe(g0);
  // The untouched sibling subtree's root is reused BY REFERENCE (structural sharing).
  expect(s0b).toBe(s0);
});

test("inline-only change reuses structure: forestNodeAllocs() <= 1+depth, sibling subtree ===", () => {
  const p = projector();
  const G = (i: number): PositionId => pid("g", i), GT = (i: number): PositionId => pid("gt", i);
  const S = (i: number): PositionId => pid("s", i), STid = (i: number): PositionId => pid("st", i);
  const gTypes = ["list", "list-item", "list", "list-item", "paragraph"]; // depth 5
  const sTypes = ["list", "list-item", "paragraph"];
  // 63-char text ⇒ each block exactly fills one 64-position leaf (marker at leaf
  // start), so a keystroke in G4 dirties ONLY G4's chunk and the whole S-subtree
  // stays clean — see the identity-ripple test above for the same fixture rationale.
  const runs = mkRuns([
    ...gTypes.map((type, i) => ({ id: G(i), type, tid: GT(i), txt: "g".repeat(63) })),
    ...sTypes.map((type, i) => ({ id: S(i), type, tid: STid(i), txt: "s".repeat(63) })),
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  for (let i = 1; i < gTypes.length; i++) d = apply(d, tx(meta, indent(d, G(i), G(i - 1), pid("op", opN++))));
  for (let i = 1; i < sTypes.length; i++) d = apply(d, tx(meta, indent(d, S(i), S(i - 1), pid("op", opN++))));

  const tree0 = p.project(d);
  eq(tree0, project(d));
  const s0 = findNode(tree0, S(0)), s2 = findNode(tree0, S(2));
  expect(s0 && s2).toBeTruthy();

  // A text keystroke in the DEEPEST block G4. Each block is 64 positions, so G4's
  // text spans positions 257..319; offset 280 lands inside it. Only G4's chunk goes
  // dirty, so only G4's node + its ancestor path (G3,G2,G1,G0) re-allocate — 5 nodes.
  d = backspace(d, 280);
  const tree1 = p.project(d);
  eq(tree1, project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // pure text edit — fast path
  expect(projectorStats(p).forestNodeAllocs()).toBeGreaterThan(0);
  expect(projectorStats(p).forestNodeAllocs()).toBeLessThanOrEqual(1 + gTypes.length); // <= 1 + depth (5)
  expect(projectorStats(p).forestNodeAllocs()).toBeLessThan(runs.length / 2); // strictly < total blocks (8) — not O(blocks)
  // The untouched sibling subtree is reused by reference across the keystroke.
  expect(findNode(tree1, S(0))).toBe(s0);
  expect(findNode(tree1, S(2))).toBe(s2);
});

// ── Pass-4 route-B (O(dirty+depth) forest traversal) ────────────────────────────
//
// Route-A reused BlockNodes by reference but still VISITED every block each pass
// (O(blocks) traversal — the ~15% wall-time regression). Route-B skips a
// provably-clean subtree WITHOUT recursing into it, so a text keystroke touches only
// O(dirty + ancestor depth) nodes. `forestVisits()` counts buildNode invocations;
// this is the regression that distinguishes route-B from route-A (which would visit
// all blocks). The structural path (cycle-break / marker / leaf-split) is route-A
// verbatim and is covered by the tests above — this pins the fast-path skip.

test("route-B deep text edit: forestVisits() <= dirty+depth (sibling subtree skipped, not visited)", () => {
  const p = projector();
  const G = (i: number): PositionId => pid("g", i), GT = (i: number): PositionId => pid("gt", i);
  const S = (i: number): PositionId => pid("s", i), STid = (i: number): PositionId => pid("st", i);
  const gTypes = ["list", "list-item", "list", "list-item", "paragraph"]; // 5-deep G chain
  const sTypes = ["list", "list-item", "paragraph"];                       // 3-deep sibling chain
  // 63-char text ⇒ each block fills its own 64-position leaf (see the identity-ripple
  // test above), so a keystroke in G4 dirties ONLY G4's chunk; the whole S-subtree
  // stays clean and MUST be grafted forward without a single buildNode recursion.
  const runs = mkRuns([
    ...gTypes.map((type, i) => ({ id: G(i), type, tid: GT(i), txt: "g".repeat(63) })),
    ...sTypes.map((type, i) => ({ id: S(i), type, tid: STid(i), txt: "s".repeat(63) })),
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  for (let i = 1; i < gTypes.length; i++) d = apply(d, tx(meta, indent(d, G(i), G(i - 1), pid("op", opN++))));
  for (let i = 1; i < sTypes.length; i++) d = apply(d, tx(meta, indent(d, S(i), S(i - 1), pid("op", opN++))));

  const tree0 = p.project(d); // cold start → structural build (visits every block)
  eq(tree0, project(d));
  const s0 = findNode(tree0, S(0)), s1 = findNode(tree0, S(1)), s2 = findNode(tree0, S(2));
  expect(s0 && s1 && s2).toBeTruthy();

  // A text keystroke in the DEEPEST G block. Only G4's chunk dirties, so dirtySet =
  // {G4} ∪ ancestors {G3,G2,G1,G0} (5 nodes). Route-B visits those 5 + the one clean
  // sibling ROOT S0 (visited once, then skipped with NO recursion) = 6. Route-A would
  // have visited all 8 blocks (recursing S0→S1→S2).
  d = backspace(d, 280);
  const tree1 = p.project(d);
  eq(tree1, project(d));
  expect(projectorStats(p).lastStructureDirty()).toBe(false); // pure text edit ⇒ fast path ⇒ skip enabled
  const totalBlocks = runs.length / 2; // 8
  // dirty(1) + G-chain ancestor depth(5) is the visit budget; the clean sibling root
  // is visited-then-skipped, so the bound the exit bar asserts is ≤ dirty+depth.
  expect(projectorStats(p).forestVisits()).toBeGreaterThan(0);
  expect(projectorStats(p).forestVisits()).toBeLessThanOrEqual(1 + gTypes.length); // ≤ dirty + depth
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // strictly sub-O(blocks): S1/S2 never visited
  // The sibling subtree is grafted forward WHOLE by reference — root AND its deep
  // descendants are === (proof the skip returned the cached subtree without rebuilding).
  expect(findNode(tree1, S(0))).toBe(s0);
  expect(findNode(tree1, S(1))).toBe(s1);
  expect(findNode(tree1, S(2))).toBe(s2);
});

test("orphaned-parent: tombstoning a parent marker reparents the orphan per pure; its node is rebuilt", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1);
  // Small single-chunk doc so deleting A's marker dirties B's chunk too (⇒ B's
  // AssembledBlock refreshes ⇒ its node is genuinely rebuilt, not merely relocated).
  let d: Doc = createDoc(sumTree([marker(A, "list"), marker(B, "list-item"), text(pid("t", 0), "bbbb")]));
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, indent(d, B, A, pid("m", 0)))); // B -> A (valid: list contains list-item)
  const tree0 = p.project(d);
  eq(tree0, project(d));
  expect(isRootChild(tree0, A)).toBe(true); // B nested under A, so A is the sole root child
  expect(isRootChild(tree0, B)).toBe(false);
  const bBefore = findNode(tree0, B);
  expect(bBefore).toBeDefined();

  d = apply(d, tx(meta, spliceAt(d, 0, 1, undefined, undefined, undefined, pid("del", 0)))); // delete A's marker at offset 0: A vanishes, B orphaned
  const tree1 = p.project(d);
  eq(tree1, project(d)); // B reparents to root (orphaned-parent), matching pure
  const bAfter = findNode(tree1, B);
  expect(bAfter).toBeDefined();
  expect(bAfter).not.toBe(bBefore); // its node was rebuilt
  expect(isRootChild(tree1, B)).toBe(true); // B promoted to root
});

// ── Route-C — leaf `turnInto` skips the structural rebuild (parentMapChanged) ────
//
// The valve's local-patch branch (turnInto/indent/new-block) used to hardcode
// structureChanged=true → an O(blocks) route-A rebuild for EVERY marker op, even a
// leaf `turnInto` where NO corrected parent moved. Route-C keys structural-ness on
// whether the corrected-parent MAP actually changed (`parentMapChanged`): a leaf
// retype takes route-B's O(dirty+depth) fast path; a retype that reparents a child
// stays structural. `forestVisits() === totalBlocks` is the structural discriminator
// (the structural path disables route-B's skip, so it visits EVERY block); a fast
// path visits < totalBlocks (clean sibling subtrees are visited-then-skipped). Each
// case also deep-equals pure `project`, the same bit-identity the fuzz differential
// enforces. RED against the pre-route-C hardcoded-true (which forced full visits).

test("route-C leaf turnInto: no corrected parent moves ⇒ fast path, sibling subtree ===, CURRENT type", () => {
  const p = projector();
  const BQ = pid("bq", 0), T = pid("t", 0);
  const S0 = pid("s", 0), S1 = pid("s", 1), S2 = pid("s", 2);
  // BQ(blockquote) > T(paragraph) is the target chain; S0(list) > S1(list-item) >
  // S2(paragraph) is an untouched sibling subtree. 63-char text ⇒ one block per leaf,
  // so retyping T dirties ONLY T's chunk — the S subtree stays clean and reusable.
  const runs = mkRuns([
    { id: BQ, type: "blockquote", tid: pid("bqt", 0), txt: "q".repeat(63) },
    { id: T, type: "paragraph", tid: pid("tt", 0), txt: "t".repeat(63) },
    { id: S0, type: "list", tid: pid("s0t", 0), txt: "a".repeat(63) },
    { id: S1, type: "list-item", tid: pid("s1t", 0), txt: "b".repeat(63) },
    { id: S2, type: "paragraph", tid: pid("s2t", 0), txt: "c".repeat(63) },
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  d = apply(d, tx(meta, indent(d, T, BQ, pid("op", opN++)))); // T under BQ (blockquote contains paragraph)
  d = apply(d, tx(meta, indent(d, S1, S0, pid("op", opN++)))); // S1 under S0
  d = apply(d, tx(meta, indent(d, S2, S1, pid("op", opN++)))); // S2 under S1
  const tree0 = p.project(d); // cold start → structural build populates caches
  eq(tree0, project(d));
  const s0Before = findNode(tree0, S0);
  expect(s0Before).toBeTruthy();

  // paragraph → heading on the childless leaf T. blockquote contains heading too, so
  // T's corrected parent (BQ) is UNCHANGED ⇒ parentMapChanged=false ⇒ fast path.
  d = apply(d, tx(meta, turnInto(d, T, "heading", pid("m", 0))));
  const tree1 = p.project(d);
  eq(tree1, project(d)); // bit-identical to pure
  const totalBlocks = runs.length / 2; // 5
  // Fast path: the clean S subtree is visited-then-skipped, never recursed. A
  // structural rebuild (the pre-route-C behavior) would visit all 5 blocks.
  expect(projectorStats(p).forestVisits()).toBeGreaterThan(0);
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // strictly sub-O(blocks): S1/S2 never visited
  expect(projectorStats(p).forestVisits()).toBeLessThanOrEqual(1 + 2); // ≤ dirty(T) + depth(BQ>T = 2)
  expect(findNode(tree1, T)!.blockType).toBe("heading"); // CURRENT type, not stale "paragraph"
  expect(findNode(tree1, S0)).toBe(s0Before); // untouched sibling subtree root reused BY REFERENCE
});

test("route-C turnInto on a parent WITH children, containment HOLDS ⇒ fast AND children hang off the retyped node", () => {
  const p = projector();
  const P = pid("p", 0), C = pid("c", 0);
  const S0 = pid("s", 0), S1 = pid("s", 1), S2 = pid("s", 2);
  // P has a real child C. Both blockquote and list-item contain `paragraph`, so
  // retyping P blockquote→list-item does NOT flip C's containment: C stays under P.
  // The leaf case (above) cannot express a stale-children bug; this one can.
  const runs = mkRuns([
    { id: P, type: "blockquote", tid: pid("pt", 0), txt: "p".repeat(63) },
    { id: C, type: "paragraph", tid: pid("ct", 0), txt: "c".repeat(63) },
    { id: S0, type: "list", tid: pid("s0t", 0), txt: "a".repeat(63) },
    { id: S1, type: "list-item", tid: pid("s1t", 0), txt: "b".repeat(63) },
    { id: S2, type: "paragraph", tid: pid("s2t", 0), txt: "d".repeat(63) },
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  d = apply(d, tx(meta, indent(d, C, P, pid("op", opN++)))); // C under P (blockquote contains paragraph)
  d = apply(d, tx(meta, indent(d, S1, S0, pid("op", opN++))));
  d = apply(d, tx(meta, indent(d, S2, S1, pid("op", opN++))));
  const tree0 = p.project(d);
  eq(tree0, project(d));
  const cBefore = findNode(tree0, C);
  expect(cBefore).toBeTruthy();
  expect(isRootChild(tree0, C)).toBe(false); // C nested under P

  d = apply(d, tx(meta, turnInto(d, P, "list-item", pid("m", 0)))); // list-item still contains paragraph
  const tree1 = p.project(d);
  eq(tree1, project(d)); // bit-identical to pure (child NOT stranded)
  const totalBlocks = runs.length / 2; // 5
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // fast path (S subtree skipped)
  const pNode = findNode(tree1, P)!;
  expect(pNode.blockType).toBe("list-item"); // retyped node carries the new type
  expect(pNode.children.some((ch) => ch.id.peer === C.peer && ch.id.counter === C.counter)).toBe(true); // C still hangs off P
  expect(isRootChild(tree1, C)).toBe(false);
  expect(findNode(tree1, C)).toBe(cBefore); // C's clean node reused by reference (only fast path can)
});

test("route-C turnInto that REPARENTS a child (containment FLIPS) ⇒ patched + correct", () => {
  const p = projector();
  const P = pid("p", 0), C = pid("c", 0);
  const S0 = pid("s", 0), S1 = pid("s", 1), S2 = pid("s", 2);
  // P(list) contains C(list-item). Retyping P list→paragraph makes C invalidly nested
  // (paragraph contains nothing) ⇒ C reparents to root. The forest is patched where C moved:
  // the clean S subtree is neither rebuilt nor walked.
  const runs = mkRuns([
    { id: P, type: "list", tid: pid("pt", 0), txt: "p".repeat(63) },
    { id: C, type: "list-item", tid: pid("ct", 0), txt: "c".repeat(63) },
    { id: S0, type: "list", tid: pid("s0t", 0), txt: "a".repeat(63) },
    { id: S1, type: "list-item", tid: pid("s1t", 0), txt: "b".repeat(63) },
    { id: S2, type: "paragraph", tid: pid("s2t", 0), txt: "d".repeat(63) },
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  d = apply(d, tx(meta, indent(d, C, P, pid("op", opN++)))); // C under P (list contains list-item)
  d = apply(d, tx(meta, indent(d, S1, S0, pid("op", opN++))));
  d = apply(d, tx(meta, indent(d, S2, S1, pid("op", opN++))));
  const tree0 = p.project(d);
  eq(tree0, project(d));
  expect(isRootChild(tree0, C)).toBe(false); // C nested under P

  d = apply(d, tx(meta, turnInto(d, P, "paragraph", pid("m", 0)))); // paragraph can't contain list-item
  const tree1 = p.project(d);
  eq(tree1, project(d)); // bit-identical to pure — C reparented to root
  // P and C are rebuilt; S0 is visited as the neighbour of the re-grouped roots (C now needs a
  // list around it, and grouping reads the roots on either side) and comes back from the cache.
  // Until 2026-12-10 this was a structural rebuild visiting all 5.
  // (forestRecomputes() = predicted.size = |{P, C}| = 2.)
  expect(projectorStats(p).forestVisits()).toBe(3);
  expect(projectorStats(p).forestRecomputes()).toBe(2);
  expect(findNode(tree1, S0), "the clean S subtree is last pass's").toBe(findNode(tree0, S0));
  expect(isRootChild(tree1, C)).toBe(true); // C promoted to root (reparented)
  expect(isRootChild(tree1, P)).toBe(true);
  expect(findNode(tree1, P)!.children.length).toBe(0); // P (now paragraph) has no corrected children
});

test("route-C A→B→A toggle: both keystrokes fast, deep-equal pure, no cached-type residue", () => {
  const p = projector();
  const T = pid("t", 0);
  const S0 = pid("s", 0), S1 = pid("s", 1), S2 = pid("s", 2);
  const runs = mkRuns([
    { id: T, type: "paragraph", tid: pid("tt", 0), txt: "t".repeat(63) },
    { id: S0, type: "list", tid: pid("s0t", 0), txt: "a".repeat(63) },
    { id: S1, type: "list-item", tid: pid("s1t", 0), txt: "b".repeat(63) },
    { id: S2, type: "paragraph", tid: pid("s2t", 0), txt: "c".repeat(63) },
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  d = apply(d, tx(meta, indent(d, S1, S0, pid("op", opN++))));
  d = apply(d, tx(meta, indent(d, S2, S1, pid("op", opN++))));
  eq(p.project(d), project(d)); // cold start
  const totalBlocks = runs.length / 2; // 4

  d = apply(d, tx(meta, turnInto(d, T, "heading", pid("m", 0)))); // A(paragraph) → B(heading)
  const treeB = p.project(d);
  eq(treeB, project(d));
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // fast
  expect(findNode(treeB, T)!.blockType).toBe("heading");

  d = apply(d, tx(meta, turnInto(d, T, "paragraph", pid("m", 1)))); // B(heading) → A(paragraph)
  const treeA = p.project(d);
  eq(treeA, project(d));
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // fast again
  expect(findNode(treeA, T)!.blockType).toBe("paragraph"); // back to A — no stale "heading" residue
});

test("route-C cycle-forming indent stays structural (parentMapChanged fast path NOT taken)", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1), C = pid("blk", 2);
  // Valid pre-cycle nesting (A under B: list contains list-item) so the memoizer holds
  // a real cached subtree the cycle must invalidate.
  let d: Doc = createDoc(sumTree([marker(A, "list-item"), text(pid("t", 0), "a".repeat(40)), marker(B, "list"), text(pid("t", 40), "b".repeat(40)), marker(C, "list-item"), text(pid("t", 80), "c".repeat(40))]));
  eq(p.project(d), project(d));
  d = apply(d, tx(meta, indent(d, A, B, pid("m", 0)))); // A -> B
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, indent(d, B, A, pid("m", 1)))); // B -> A: forms A<->B cycle
  const tree = p.project(d);
  eq(tree, project(d)); // both promoted to root, matching pure
  // The cycle branch (NOT the parentMapChanged local-patch) handles this: it sets
  // forestRecomputeCount = assembled.length. The local-patch branches set predicted.size
  // (here |{A,B}| = 2 < 3), so forestRecomputes() === 3 proves the cycle machinery ran.
  expect(projectorStats(p).forestRecomputes()).toBe(3); // all blocks — full rebuild via the cycle branch
  expect(projectorStats(p).forestVisits()).toBe(3); // structural: every block visited (skip disabled)
  expect(isRootChild(tree, A)).toBe(true);
  expect(isRootChild(tree, B)).toBe(true);
});

// ── Route-C ∩ undo: the turnInto round-trip seam weld ───────────────────────────
//
// Route-C's fast path (parentMapChanged=false ⇒ O(dirty+depth), see the leaf
// turnInto test above) has to survive a SECOND keystroke that undoes the first —
// and that second keystroke's mark op isn't hand-authored, it's the REAL engine
// output of `History.undo` (a mark counter-op restoring "paragraph"). This pins
// that the counter-op presents to the projector IDENTICALLY to a hand-authored
// reversal: fast path taken BOTH directions, bit-identical to pure `project` after
// each, and the untouched sibling subtree stays === across BOTH keystrokes.
test("route-C ∩ undo: turnInto then undo — fast path BOTH directions, blockType restored, no residue", () => {
  const p = projector();
  const BQ = pid("bq", 0), T = pid("t", 0);
  const S0 = pid("s", 0), S1 = pid("s", 1), S2 = pid("s", 2);
  // Same fixture shape as the leaf-turnInto route-C test above: BQ(blockquote) >
  // T(paragraph) is the target chain; S0(list) > S1(list-item) > S2(paragraph) is
  // an untouched sibling subtree, each block filling its own 64-position leaf.
  const meta = { origin: "t", peer: "a" } as const;
  const runs = mkRuns([
    { id: BQ, type: "blockquote", tid: pid("bqt", 0), txt: "q".repeat(63) },
    { id: T, type: "paragraph", tid: pid("tt", 0), txt: "t".repeat(63) },
    { id: S0, type: "list", tid: pid("s0t", 0), txt: "a".repeat(63) },
    { id: S1, type: "list-item", tid: pid("s1t", 0), txt: "b".repeat(63) },
    { id: S2, type: "paragraph", tid: pid("s2t", 0), txt: "c".repeat(63) },
  ]);
  let d: Doc = createDoc(sumTree(runs));
  let opN = 0;
  d = apply(d, tx(meta, indent(d, T, BQ, pid("op", opN++)))); // T under BQ (blockquote contains paragraph)
  d = apply(d, tx(meta, indent(d, S1, S0, pid("op", opN++)))); // S1 under S0
  d = apply(d, tx(meta, indent(d, S2, S1, pid("op", opN++)))); // S2 under S1
  const tree0 = p.project(d); // cold start → structural build populates caches
  eq(tree0, project(d));
  const s0Before = findNode(tree0, S0);
  expect(s0Before).toBeTruthy();
  expect(findNode(tree0, T)!.blockType).toBe("paragraph");
  const totalBlocks = runs.length / 2; // 5
  const depthBQtoT = 2; // BQ > T

  // paragraph → heading on T, via a real History (peer "a") so the undo below
  // produces the engine's actual counter-op, not a hand-rolled inverse.
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const beforeTurn = d;
  const turnTx = tx(meta, turnInto(d, T, "heading", pid("a", 0)));
  d = apply(d, turnTx);
  h = commit(h, turnTx, beforeTurn);

  const tree1 = p.project(d);
  eq(tree1, project(d)); // bit-identical to pure
  // Fast path (route-C): blockquote contains heading too, so T's corrected parent
  // (BQ) is unchanged ⇒ parentMapChanged=false ⇒ O(dirty+depth), not O(blocks).
  expect(projectorStats(p).forestVisits()).toBeGreaterThan(0);
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks);
  expect(projectorStats(p).forestVisits()).toBeLessThanOrEqual(1 + depthBQtoT);
  expect(findNode(tree1, T)!.blockType).toBe("heading");
  expect(findNode(tree1, S0)).toBe(s0Before); // sibling subtree untouched by the turnInto keystroke

  // Undo: the REAL engine counter-op — a "blockType" mark op that removes T's
  // "heading" override, letting attrs fall back to T's own declared markerType
  // ("paragraph"). Structurally identical in shape to turnInto's own mark op (same
  // marker id, single position), so it must take the SAME fast path.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  const tree2 = p.project(d);
  eq(tree2, project(d)); // bit-identical to pure, again
  expect(projectorStats(p).forestVisits()).toBeGreaterThan(0);
  expect(projectorStats(p).forestVisits()).toBeLessThan(totalBlocks); // fast path taken on the undo too
  expect(projectorStats(p).forestVisits()).toBeLessThanOrEqual(1 + depthBQtoT);
  expect(findNode(tree2, T)!.blockType).toBe("paragraph"); // restored — no stale "heading" residue
  expect(findNode(tree2, S0)).toBe(s0Before); // sibling subtree === across BOTH keystrokes
});
