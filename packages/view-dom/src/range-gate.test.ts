// @vitest-environment jsdom
import { expect, test } from "vitest";
import {
  sumTree,
  marker,
  text,
  pid,
  spliceAt,
  applyOp,
  createAllocator,
  materialize,
  positionIdAt,
  isDeleted,
  attributesAt,
  attrsEqual,
  addMark,
  emptyHistory,
  commit,
  undo,
  apply,
  doc as fixtureDoc,
  type Doc,
  type Run,
} from "@zettel/model";
import { projector } from "@zettel/projection";
import { reconcile } from "./reconcile.js";
import { planEdit } from "./input.js";
import { zid } from "./render.js";
import { mount } from "./mount.js";

// M3.1b GATE task: cross-block range operations (delete/type-over) plus the
// undo-of-type-over REVIVE seam (welding range selection to the undo slice's
// invertSplice machinery). Three gates:
//   1. cross-block delete (merge)      -- touched <= dirty, materialize joins prefix+suffix
//   2. cross-block type-over (replace) -- same span, "X" typed over it
//   3. undo-of-type-over revive seam   -- same PositionIds live again, marks intact
// Gate 4 (valve counters) is mostly Task 2's territory (mount.input.test.ts already
// pins fallbacks()'s degraded single-char delete); this file adds only the one thing
// Task 2 didn't cover -- a genuine mount-level multi-range drive.

// Same chunk-sizing convention as incremental-gate.test.ts / incremental-undo.test.ts:
// each block is sized to EXACTLY fill its own 64-position sumTree leaf (marker +
// 63-char text == LEAF_TARGET), so every block owns a private chunk and a cross-block
// edit's dirtiness is legible against a real per-block dirty bound instead of being
// swamped by shared-leaf noise.
const LEAF = 64;
const BLOCK_COUNT = 7;
// A distinct repeated letter per block ('a','b','c',...) instead of a uniform "x" --
// makes materialize assertions self-checking (a wrong prefix/suffix boundary shows up
// as the wrong LETTER, not just the wrong length) without hardcoding magic strings.
const charFor = (i: number): string => String.fromCharCode(97 + i);
const flatRuns = (agentId: string, n = BLOCK_COUNT): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid(agentId, i * LEAF), "paragraph"));
    runs.push(text(pid(agentId, i * LEAF + 1), charFor(i).repeat(LEAF - 1)));
  }
  return runs;
};
const flatDoc = (agentId = "base", n = BLOCK_COUNT): Doc => ({ store: sumTree(flatRuns(agentId, n)), markOps: [] });
const blockText = (i: number): string => " " + charFor(i).repeat(LEAF - 1); // marker (literal space) + this block's text

// The cross-block span shared by Gates 1 & 2: starts mid-block-2's text (block 2's OWN
// marker survives -- it becomes the merged block's marker) and ends mid-block-4's text
// (block 3's marker AND block 4's marker are both INSIDE [lo,hi), so both get deleted;
// block 4's text tail survives as the merged block's suffix). Blocks 0, 1, 5, 6 are
// entirely outside the span -- the flanking, unaffected control group.
const MERGE_LO_BLOCK = 2;
const MERGE_HI_BLOCK = 4;
const LO_IN_BLOCK = 30; // char offset within block 2's 63-char text run
const HI_IN_BLOCK = 30; // char offset within block 4's 63-char text run
const spanFor = (): { lo: number; hi: number } => {
  const lo = MERGE_LO_BLOCK * LEAF + 1 + LO_IN_BLOCK; // +1 to step past the block's own marker
  const hi = MERGE_HI_BLOCK * LEAF + 1 + HI_IN_BLOCK;
  return { lo, hi };
};
// The merged block's expected prefix/suffix, derived from the SAME source strings the
// fixture is built from (not independently hand-computed numbers) so a boundary-offset
// mistake in the test itself can't silently cancel out.
const expectedPrefix = charFor(MERGE_LO_BLOCK).repeat(LO_IN_BLOCK);
const expectedSuffix = charFor(MERGE_HI_BLOCK).repeat(LEAF - 1 - HI_IN_BLOCK);

test("Gate 1 -- cross-block delete: merges blocks 2-4 into one, touched <= dirty, flanking blocks reference-stable", () => {
  const doc1 = flatDoc();
  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.touched).toBe(BLOCK_COUNT);

  const elsBeforeByKey = new Map(Array.from(root.children).map((el) => [el.getAttribute("data-z"), el]));

  const { lo, hi } = spanFor();
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const doc2 = applyOp(doc1, spliceAt(doc1, lo, hi - lo, undefined, undefined, undefined, lid));

  const expectedMaterialize =
    blockText(0) + blockText(1) + (" " + expectedPrefix + expectedSuffix) + blockText(5) + blockText(6);
  expect(materialize(doc2)).toBe(expectedMaterialize); // block-1 prefix + block-3 suffix joined into ONE block

  const tree2 = p.project(doc2);
  expect(tree2.children.length).toBe(BLOCK_COUNT - 2); // 3 blocks -> 1 (removed 2)
  // The surviving merged block keeps block 2's OWN marker id -- it's the block that
  // absorbed blocks 3 & 4, not a freshly-minted one.
  expect(tree2.children[2]!.id).toEqual(tree1.children[MERGE_LO_BLOCK]!.id);
  // Blocks 0, 5 & 6 are the exact same projected BlockNode objects, pre- and post-edit --
  // the projector's chunk cache proves these chunks were never touched by an edit that
  // lives entirely inside blocks 1-4's own chunks (see the FINDING below for why 1, not
  // just 2-4, is in that set).
  expect(tree2.children[0]).toBe(tree1.children[0]);
  expect(tree2.children[3]).toBe(tree1.children[5]);
  expect(tree2.children[4]).toBe(tree1.children[6]);
  // FINDING (real, not fudged): block 1 -- the edit's immediate PREDECESSOR, entirely
  // outside [lo,hi) -- also gets a fresh BlockNode object, not the cached one. This is
  // the sumTree's seam re-canonicalization (sumtree.ts's tryFastSplice: the window fed to
  // spliceRuns always includes the previous leaf's last run alongside the target leaf,
  // to correctly merge any run straddling the seam) combined with the multi-leaf span
  // here forcing the REBUILD-FIRST path -- same "conservative predecessor" shape
  // incremental-gate.test.ts's Gate 3 documents for a split. Content is byte-identical
  // (block 1's own text never changed), but object identity is not preserved.
  expect(tree2.children[1]).not.toBe(tree1.children[1]);

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  // DIRTY upper bound: the edit's own span touches blocks 2-4 (3 chunks), plus the
  // documented conservative-predecessor sweep of block 1 -- 4 chunks total. touched can
  // never legitimately exceed that, because blocks 0, 5 & 6's chunks were never in the
  // affected region (or adjacent to it) at all.
  const DIRTY = (MERGE_HI_BLOCK - MERGE_LO_BLOCK + 1) + 1; // 3 affected + 1 conservative predecessor = 4
  expect(gen2.touched).toBeLessThanOrEqual(DIRTY);
  expect(gen2.touched).toBeGreaterThan(0); // sanity: the merge is not a no-op
  expect(gen2.removed).toBe(2); // blocks 3 & 4's elements leave the tree
  expect(root.children.length).toBe(BLOCK_COUNT - 2);

  // Flanking blocks' DOM elements are reference-identical by key -- untouched by the
  // cross-block op, exactly as their BlockNode reference-stability above predicts. Block
  // 1 is deliberately excluded here (see the FINDING above): its element gets re-patched
  // (same content, new object), so it does NOT stay reference-identical.
  for (const i of [0, 5, 6]) {
    const key = zid(tree1.children[i]!.id);
    expect(root.querySelector(`[data-z="${key}"]`)).toBe(elsBeforeByKey.get(key));
  }
  expect(root.textContent).toBe(materialize(doc2).replace(/ /g, "")); // sanity cross-check vs. the DOM itself
});

test("Gate 2 -- cross-block type-over: replaces blocks 2-4's span with 'X', caretAfter = lo + 1, touched <= dirty", () => {
  const doc1 = flatDoc();
  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  const { lo, hi } = spanFor();
  const alloc = createAllocator("edit", 1000);
  const plan = planEdit(doc1, alloc, { kind: "replace", lo, hi, text: "X" });
  expect(plan).not.toBeNull();
  expect(plan!.caretAfter).toBe(lo + 1);

  const doc2 = apply(doc1, plan!.txn);
  const expectedMaterialize =
    blockText(0) + blockText(1) + (" " + expectedPrefix + "X" + expectedSuffix) + blockText(5) + blockText(6);
  expect(materialize(doc2)).toBe(expectedMaterialize); // prefix + "X" + suffix, one merged block

  const tree2 = p.project(doc2);
  expect(tree2.children.length).toBe(BLOCK_COUNT - 2);

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  // Same DIRTY bound and same conservative-predecessor finding as Gate 1 (block 1, the
  // edit's immediate predecessor, is also swept in by the multi-leaf rebuild path).
  const DIRTY = (MERGE_HI_BLOCK - MERGE_LO_BLOCK + 1) + 1; // 4
  expect(gen2.touched).toBeLessThanOrEqual(DIRTY);
  expect(gen2.removed).toBe(2);
  expect(root.children.length).toBe(BLOCK_COUNT - 2);
});

// -----------------------------------------------------------------------------
// Gate 3 -- undo-of-type-over REVIVE seam (the M3.1b x undo weld).
// -----------------------------------------------------------------------------
// A WITHIN-block type-over over marked (bold) text, committed to History, then undone.
// This exercises transaction.ts's invertSplice: the inverse of a delete-and-insert
// splice DELETES the inserted ids and REVIVES the originally-deleted ids -- so the
// assertion isn't just "the text looks right again", it's "the SAME PositionIds came
// back to life, still carrying the SAME mark".
const UNDO_BLOCK_COUNT = 5;
const UNDO_EDIT_BLOCK = 2;
// Bold span well inside block 2's text, away from both the marker and the block's own
// text-run boundaries. Block 2 is (per this file's chunk-sizing convention) sized to
// EXACTLY fill its own 64-position leaf, so the type-over's net +1-atom insert DOES
// overflow it and force a leaf split at edit time -- see the FINDING in the undo
// assertions below for what that costs on undo specifically.
const BOLD_A_IN_BLOCK = 20;
const BOLD_B_IN_BLOCK = 30; // 10 chars marked bold

test("Gate 3 -- undo of a within-block type-over over bolded text revives the SAME ids with the mark intact, touched <= dirty", () => {
  const doc0 = flatDoc("base", UNDO_BLOCK_COUNT);
  const a = UNDO_EDIT_BLOCK * LEAF + 1 + BOLD_A_IN_BLOCK;
  const b = UNDO_EDIT_BLOCK * LEAF + 1 + BOLD_B_IN_BLOCK;

  // Capture the PositionIds under the bold span BEFORE anything happens -- the ground
  // truth "same ids" is compared against.
  const originalIds = [];
  for (let o = a; o < b; o++) originalIds.push(positionIdAt(doc0, o));

  const markAlloc = createAllocator("mark", 1);
  const markChange = addMark(doc0, a, b, "bold", markAlloc.alloc(1)[0]!, true);
  const doc1 = applyOp(doc0, markChange);

  // Ground truth: bold covers exactly [a,b), nothing outside it.
  for (let o = a; o < b; o++) expect(attributesAt(doc1, o)["bold"]).toBe(true);
  expect(attributesAt(doc1, a - 1)["bold"]).toBeUndefined();
  expect(attributesAt(doc1, b)["bold"]).toBeUndefined();
  const attrsBefore = Array.from({ length: b - a }, (_, i) => attributesAt(doc1, a + i));

  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  // The type-over: ONE splice, delete [a,b) + insert "X" -- exactly planEdit's "replace"
  // shape, exactly what a real type-over-a-selection gesture produces.
  let h = emptyHistory("user");
  const editAlloc = createAllocator("user", 1);
  const plan = planEdit(doc1, editAlloc, { kind: "replace", lo: a, hi: b, text: "X" });
  expect(plan).not.toBeNull();
  const preEditDoc = doc1;
  const doc2 = apply(doc1, plan!.txn);
  h = commit(h, plan!.txn, preEditDoc);

  // The typed "X"'s id, so its tombstoned-ness can be checked after undo.
  const xId = positionIdAt(doc2, a);
  expect(materialize(doc2)).not.toBe(materialize(doc1)); // sanity: the edit actually did something

  const tree2 = p.project(doc2);
  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  // The type-over ITSELF is genuinely local: block 2 (the edit) plus block 1 (the
  // documented conservative predecessor, same finding as Gates 1 & 2) -- never blocks 0,
  // 3 or 4.
  expect(gen2.touched).toBeLessThanOrEqual(2);
  expect(gen2.removed).toBe(0); // no block boundary crossed -- still UNDO_BLOCK_COUNT blocks

  // Undo through the SAME history machinery incremental-undo.test.ts exercises.
  const { doc: doc3, history: h2 } = undo(h, doc2, editAlloc);
  void h2;

  const tree3 = p.project(doc3);
  const gen3 = reconcile(root, tree3, gen2.nodeMap);

  // (1) materialize is restored bit-for-bit.
  expect(materialize(doc3)).toBe(materialize(doc1));

  // (2) THE REVIVE: the SAME PositionIds are live again at [a,b) -- not a fresh
  // reconstruction under new ids. positionIdAt is LIVE-space; since the doc's shape
  // outside [a,b) never changed, live offset a..b-1 must resolve to the ORIGINAL ids.
  for (let i = 0; i < originalIds.length; i++) {
    expect(positionIdAt(doc3, a + i)).toEqual(originalIds[i]);
    expect(isDeleted(doc3, originalIds[i]!)).toBe(false); // revived, not still dead
  }

  // (3) THE WELD: the bold mark is intact over the revived range -- attributesAt is
  // bit-identical (attrsEqual, not just materialize) to what it was BEFORE the
  // type-over ever happened. This is the actual pin-2 seam: invertSplice's
  // `reviveIds = s.deleteIds` resurrects the tombstones IN PLACE (same ids, same mark
  // anchors resolve the same way), not a copy that happens to look the same.
  for (let i = 0; i < attrsBefore.length; i++) {
    const after = attributesAt(doc3, a + i);
    expect(attrsEqual(after, attrsBefore[i]!)).toBe(true);
    expect(after["bold"]).toBe(true);
  }

  // (4) The typed "X" is tombstoned (its insert's inverse is a delete).
  expect(isDeleted(doc3, xId)).toBe(true);

  // (5) touched <= dirty -- but NOT the tight local bound the edit itself got. This is a
  // genuine, non-fudged FINDING, not the expected happy-path number:
  //
  // The type-over's insert ("X") pushed block 2's leaf from exactly LEAF_TARGET (64) full
  // atoms to 65, forcing a leaf SPLIT at edit time (sumtree.ts's tryFastSplice, the
  // overflow branch). transaction.ts's invertSplice then makes undo's op carry a
  // non-empty `reviveIds`, and sumtree.ts's tryFastSplice UNCONDITIONALLY bails to the
  // store's rebuild-first path for any revive ("revives always take the rebuild-first
  // path (may flip liveness anywhere)" -- see the comment on tryFastSplice). Rebuild-first
  // is still content-correct (materialize/ids/marks above all prove that), and reuses a
  // leaf's id/version whenever its content is byte-identical to last time (ADR 007) --
  // but that positional reuse is keyed off the leaf's INDEX in a fresh left-to-right walk,
  // and the earlier overflow split changed how many leaves exist from block 2 onward. So
  // undoing a type-over that happened to overflow its leaf re-touches every chunk from the
  // edit point onward, not just its local neighborhood -- this run's actual dirty set is
  // blocks 1-4 (predecessor through the LAST block), only block 0 stays untouched. touched
  // is still bounded (it can't exceed the document), but the bound here is
  // UNDO_BLOCK_COUNT - 1, not the small constant the edit itself achieved.
  const DIRTY = UNDO_BLOCK_COUNT - 1; // 4 -- see the FINDING above
  expect(gen3.touched).toBeLessThanOrEqual(DIRTY);
  expect(gen3.touched).toBeGreaterThan(2); // the finding is real: it DOES exceed the edit's own bound
  expect(gen3.removed).toBe(0); // no block boundary crossed here either
  // Only block 0 -- entirely outside the rebuild-first walk's reach in this doc -- stays
  // reference-stable straight through edit + undo.
  expect(root.children[0]).toBe(gen1.nodeMap.get(tree1.children[0]!)!.el);
});

// -----------------------------------------------------------------------------
// Gate 4 -- valve counter gates.
// -----------------------------------------------------------------------------
// The degraded word-delete-on-fallback single-char delete is already Task 2's territory
// (mount.input.test.ts's "REGRESSION: Backspace..." + "fallbacks() counts every event..."
// tests drive exactly that path end-to-end and count it via fallbacks()). What Task 2's
// suite never actually exercises is `multiRange()` being incremented for real -- every
// existing mount-level test either gets a single target range or (jsdom's common case) no
// getTargetRanges() at all. This closes that one gap: a real dispatched beforeinput event
// whose getTargetRanges() reports MORE THAN ONE range, exactly the multi-range Selection
// case valve.ts's chooseRange documents (Firefox column/box select).
test("Gate 4 -- a genuine multi-range beforeinput increments multiRange(), not fallbacks(), and edits via the FIRST range", () => {
  const d = fixtureDoc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdef"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, d);

  const p = root.querySelector("p")!;
  const textNode = p.firstChild as Text;
  expect(textNode.nodeType).toBe(Node.TEXT_NODE);

  // Two DISTINCT ranges (a real Range structurally satisfies StaticRangeLike: it has the
  // same four fields targetRangeToModel reads) -- range0 selects "ab" (offsets 0-2), range1
  // selects "ef" (offsets 4-6). chooseRange's "multi-first" arm takes range0 and drops
  // range1 entirely -- v1's documented, deliberate behavior (valve.ts).
  const range0 = document.createRange();
  range0.setStart(textNode, 0);
  range0.setEnd(textNode, 2);
  const range1 = document.createRange();
  range1.setStart(textNode, 4);
  range1.setEnd(textNode, 6);

  const event = new InputEvent("beforeinput", { inputType: "deleteContentBackward", data: null, cancelable: true, bubbles: true });
  // jsdom's InputEvent has no getTargetRanges at all (see mount.ts's typeof guard) --
  // monkey-patch this ONE event instance so the valve takes the "multi-first" arm instead
  // of falling through to the getSelection fallback every other test in this suite hits.
  (event as unknown as { getTargetRanges: () => StaticRange[] }).getTargetRanges = () => [range0 as unknown as StaticRange, range1 as unknown as StaticRange];

  root.dispatchEvent(event);

  expect(handle.multiRange()).toBe(1);
  expect(handle.fallbacks()).toBe(0); // NOT routed through the fallback arm -- getTargetRanges reported real ranges
  // The edit used range0 ("ab"), not range1 ("ef") -- deleteContentBackward over [0,2)
  // removes "ab", leaving "cdef".
  expect(materialize(handle.getDoc())).toBe(" cdef");

  handle.destroy();
  root.remove();
});
