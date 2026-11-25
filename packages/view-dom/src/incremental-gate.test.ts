// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import * as model from "@zettel/model";
import {
  addMark,
  sumTree,
  arrayStore,
  marker,
  text,
  pid,
  spliceAt,
  applyOp,
  createAllocator,
  type Doc,
  type Run,
} from "@zettel/model";
import { projector } from "@zettel/projection";
import type { BlockNode } from "@zettel/projection";
import { render, zid } from "./render.js";
import { domPointToOffset } from "./selection.js";
import { reconcile } from "./reconcile.js";
import { rootBlocks } from "@zettel/projection";

// M3.1a headline evidence: reconcile's DOM touches are O(dirty), not O(document size).
// Six gates, per docs/decisions and the task-3 brief:
//   1. sumTree, one-block edit -> touched===1  (the O(dirty) proof)
//   2. arrayStore, SAME edit  -> touched===40 (the non-vacuity twin: proves 1 isn't tautological)
//   3. split                  -> touched===2  (patched survivor + new block)
//   4. merge                  -> touched===1, removed===1 (patched survivor, removed victim)
//   5. non-successor doc      -> full structural fallback, no stale reuse, no throw
//   6. flat-corpus caret guard -> the container-addressed throw is unreached (no containers here)

const BLOCK_COUNT = 40;
const LEAF = 64; // marker(1 position) + text(63 chars) == sumTree's LEAF_TARGET (see sumtree.ts)

// BLOCK_COUNT flat paragraph blocks on `agentId`, each sized to EXACTLY fill its OWN
// sumTree leaf (marker + 63-char text = 64 atoms). This is load-bearing, not cosmetic:
// sumTree dirties per-CHUNK, so unless every block owns a private leaf, editing any one
// block would dirty a shared leaf and rebuild every block sharing it -- defeating the very
// reference-stability the O(dirty) gate exists to prove. Mirrors the identical fixture
// rationale in reconcile.incremental.test.ts and projection-incremental.test.ts.
const flatRuns = (agentId: string, n = BLOCK_COUNT): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid(agentId, i * LEAF), "paragraph"));
    runs.push(text(pid(agentId, i * LEAF + 1), "x".repeat(LEAF - 1)));
  }
  return runs;
};

const sumTreeDoc = (agentId = "base", n = BLOCK_COUNT): Doc => ({ store: sumTree(flatRuns(agentId, n)), markOps: [], unplaced: new Map() });
const arrayStoreDoc = (agentId = "base", n = BLOCK_COUNT): Doc => ({ store: arrayStore(flatRuns(agentId, n)), markOps: [], unplaced: new Map() });

const CHECKED_TASK_COUNT = 40;
const TASK_TEXT = "x".repeat(LEAF - 2);
const checkedTaskDoc = (): Doc => {
  const listId = pid("tasks", 0);
  const runs: Run[] = [marker(listId, "list")];
  for (let i = 0; i < CHECKED_TASK_COUNT; i++) {
    runs.push(marker(pid("tasks", 1 + i * LEAF), "list-item", {}, listId));
    runs.push(text(pid("tasks", 2 + i * LEAF), TASK_TEXT));
  }
  let d: Doc = { store: sumTree(runs), markOps: [], unplaced: new Map() };
  for (let i = 0; i < CHECKED_TASK_COUNT; i++) {
    const itemOffset = 1 + i * LEAF;
    d = applyOp(d, addMark(d, itemOffset, itemOffset + 1, "checked", pid("checked", i), i % 2 === 0));
  }
  return d;
};

test("Gate 1 -- O(dirty) on sumTree: a one-char edit in one middle block touches exactly 1, removed 0, the other 39 elements stay ===", () => {
  const doc1 = sumTreeDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.touched).toBe(BLOCK_COUNT); // first mount: every block is "new"
  expect(gen1.removed).toBe(0);

  const elsBefore = Array.from(root.children); // captured BEFORE the edit, per-block element identity
  expect(elsBefore.length).toBe(BLOCK_COUNT);

  const EDIT_BLOCK = 20;
  const editOffset = EDIT_BLOCK * LEAF + 30; // well inside block 20's 63-char text run
  // A same-length-preserving DELETE (not an insert): block 20's marker+text exactly fills
  // its 64-position leaf, so an insert would overflow it and force a leaf split -- a
  // structural change that (correctly) dirties neighboring chunks too. A delete only
  // tombstones the position (the leaf's full length, tombstones included, is unchanged),
  // so the store never splits/merges a leaf here.
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const doc2 = applyOp(doc1, spliceAt(doc1, editOffset, 1, undefined, undefined, undefined, lid));

  const tree2 = p.project(doc2);
  // Sanity precondition: every block EXCEPT the edited one kept its BlockNode reference;
  // the edited one got a fresh one. If this ever fails, touched===1 below would be passing
  // for the wrong reason (or failing for an unrelated one).
  for (let i = 0; i < BLOCK_COUNT; i++) {
    if (i === EDIT_BLOCK) expect(tree2.children[i]).not.toBe(tree1.children[i]);
    else expect(tree2.children[i]).toBe(tree1.children[i]);
  }

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  expect(gen2.touched).toBe(1); // THE headline number: O(dirty), not O(document size)
  expect(gen2.removed).toBe(0);
  for (let i = 0; i < BLOCK_COUNT; i++) {
    if (i === EDIT_BLOCK) continue;
    expect(root.children[i]).toBe(elsBefore[i]); // untouched blocks' DOM elements are reference-identical
  }
  expect(root.children[EDIT_BLOCK]!.textContent!.length).toBe(LEAF - 2); // 63 minus the deleted char
});

// A BLOCK INSIDE A CONTAINER, which is where real documents keep their blocks. Gate 1's corpus is
// root-level paragraphs, so it cannot see this: on a FRESH render the only nodeMap entry recorded
// is the top-level one, because a fresh subtree is built by `renderBlock`, which never recorded its
// descendants. The projector hands back reference-identical children immediately (measured: 198 of
// 200 at generation 2), so the cache is ready and the map is empty -- and the first keystroke after
// mount rebuilds EVERY block in the container (201 of 201, against 1 of 200 root-level paragraphs).
// It self-heals at generation 3, because by then reconcileChildren has recorded them, which is why
// it never showed up as slow typing -- only as a mount cost.
//
// The invariant is stated as an equality rather than a number: the FIRST keystroke after mount must
// cost what the SECOND does. A hard-coded count would drift with unrelated container bookkeeping.
const CONTAINED = 200;
const containerDoc = (): Doc => {
  const listId = pid("cont", 0);
  const runs: Run[] = [marker(listId, "list")];
  for (let i = 0; i < CONTAINED; i++) {
    runs.push(marker(pid("cont", 1 + i * LEAF), "list-item", {}, listId));
    runs.push(text(pid("cont", 2 + i * LEAF), "x".repeat(LEAF - 2)));
  }
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
};

test("Gate 1d -- inside a container, the FIRST keystroke after mount costs what the second does", () => {
  const doc1 = containerDoc();
  const p = projector();
  const root = document.createElement("div");
  // PROJECT ONCE. A second `project` of the same doc perturbs the projector's incremental caches,
  // so the tree reconciled and the tree asserted over must be the same object -- otherwise this
  // gate measures cache churn it created itself, which is how its first draft "failed" against a
  // working fix.
  const tree1 = p.project(doc1);
  let gen = reconcile(root, tree1, undefined, doc1);

  // NON-VACUITY: the corpus really is one container holding CONTAINED blocks, which is the only
  // shape that can lose the reference-skip. A flat corpus would make the equality trivial.
  expect(rootBlocks(tree1)[0]!.children.length).toBe(CONTAINED);

  const editAt = 1 + 20 * LEAF + 5;
  let d: Doc = doc1;
  const touches: number[] = [];
  for (let k = 1; k <= 2; k++) {
    d = applyOp(d, spliceAt(d, editAt, 1, undefined, undefined, undefined, pid("del", k)));
    gen = reconcile(root, p.project(d), gen.nodeMap, d);
    touches.push(gen.touched);
  }
  const [first, second] = touches as [number, number];
  // Before the fix: 201 then 3.
  expect(first, `first keystroke rebuilt ${first} blocks, second rebuilt ${second}`).toBe(second);
  // And it is O(dirty), not O(document) -- an equality alone would also be satisfied by both
  // being 201, which is the failure wearing a disguise.
  expect(first).toBeLessThan(CONTAINED);
});

test("Gate 1b -- checked task reconcile consumes projected checked state, not record-wide marker attrs", () => {
  const attrsAt = vi.spyOn(model, "attributesAt");
  try {
    const doc1 = checkedTaskDoc();
    const p = projector();
    const tree1 = p.project(doc1);
    const root = document.createElement("div");
    const gen1 = reconcile(root, tree1, undefined, doc1);

    const editOffset = 1 + 20 * LEAF + 10;
    const doc2 = applyOp(doc1, spliceAt(doc1, editOffset, 1, undefined, undefined, undefined, pid("del-task", 0)));
    const tree2 = p.project(doc2);
    attrsAt.mockClear();

    reconcile(root, tree2, gen1.nodeMap, doc2);

    expect(attrsAt).not.toHaveBeenCalled();
  } finally {
    attrsAt.mockRestore();
  }
});

// A NESTED list-item is the case Gate 1b cannot see. decorateQuestion's cheap exit is
// `b.children.length === 0`, so a corpus of LEAF list-items (Gate 1b's) can never reach the
// expensive branch -- the gate passed while every PARENT list-item in a real document paid a
// record-wide offsetOf + attributesAt on every repaint, question or not. Found 2026-09-24 from
// "typing has got slow, especially in deeply nested list items": 400 nested parents cost 400
// attributesAt calls and ~16ms PER KEYSTROKE, all of it for blocks that are not questions.
//
// The corpus here is deliberately NESTED and question-FREE: the invariant is that a document
// with no question anywhere costs nothing to check, however deep its lists go.
const NESTED_GROUPS = 20;
const nestedListDoc = (): Doc => {
  const listId = pid("nest", 0);
  const runs: Run[] = [marker(listId, "list")];
  let at = 1;
  for (let i = 0; i < NESTED_GROUPS; i++) {
    const itemId = pid("nest", at);
    runs.push(marker(itemId, "list-item", {}, listId)); at++;
    runs.push(text(pid("nest", at), TASK_TEXT)); at += TASK_TEXT.length;
    const subId = pid("nest", at);
    runs.push(marker(subId, "list", {}, itemId)); at++;                 // sub-list under the item
    runs.push(marker(pid("nest", at), "list-item", {}, subId)); at++;   // the nested option-shaped child
    runs.push(text(pid("nest", at), TASK_TEXT)); at += TASK_TEXT.length;
  }
  let d: Doc = { store: sumTree(runs), markOps: [], unplaced: new Map() };
  for (let i = 0; i < NESTED_GROUPS; i++) {
    d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", i), i % 2 === 0));
  }
  return d;
};

test("Gate 1c -- a NESTED, question-free list costs zero attributesAt on reconcile", () => {
  const attrsAt = vi.spyOn(model, "attributesAt");
  try {
    const doc1 = nestedListDoc();
    const p = projector();
    const tree1 = p.project(doc1);
    const root = document.createElement("div");
    const gen1 = reconcile(root, tree1, undefined, doc1);

    const doc2 = applyOp(doc1, spliceAt(doc1, 3, 1, undefined, undefined, undefined, pid("del-nested", 0)));
    const tree2 = p.project(doc2);
    attrsAt.mockClear();

    reconcile(root, tree2, gen1.nodeMap, doc2);

    // NON-VACUITY: the corpus really does contain parent list-items, which is the only shape
    // that can reach the expensive branch. Without this, a fixture that accidentally projected
    // no children would make the gate pass by having nothing to test.
    const parents = rootBlocks(tree2)[0]!.children.filter((c) => c.children.length > 0);
    expect(parents.length).toBe(NESTED_GROUPS);

    expect(attrsAt).not.toHaveBeenCalled();
  } finally {
    attrsAt.mockRestore();
  }
});

test("Gate 2 -- arrayStore non-vacuity twin: the SAME edit touches ALL 40 blocks, and both backends project identical text", () => {
  const EDIT_BLOCK = 20;
  const editOffset = EDIT_BLOCK * LEAF + 30;

  // sumTree side (reference / contrast leg): identical fixture and edit to Gate 1.
  const sDoc1 = sumTreeDoc();
  const sP = projector();
  const sTree1 = sP.project(sDoc1);
  const sRoot = document.createElement("div");
  const sGen1 = reconcile(sRoot, sTree1, undefined);
  const sAlloc = createAllocator("edit-s", 1000);
  const sDoc2 = applyOp(sDoc1, spliceAt(sDoc1, editOffset, 1, undefined, undefined, undefined, sAlloc.alloc(1)[0]!));
  const sTree2 = sP.project(sDoc2);
  const sGen2 = reconcile(sRoot, sTree2, sGen1.nodeMap);
  expect(sGen2.touched).toBe(1); // contrast anchor, re-proven in the same test as the twin below

  // arrayStore side (the non-vacuity twin): { store: arrayStore(runs), markOps: [] }.
  const aDoc1 = arrayStoreDoc();
  const aP = projector();
  const aTree1 = aP.project(aDoc1);
  const aRoot = document.createElement("div");
  const aGen1 = reconcile(aRoot, aTree1, undefined);
  const aAlloc = createAllocator("edit-a", 1000);
  const aDoc2 = applyOp(aDoc1, spliceAt(aDoc1, editOffset, 1, undefined, undefined, undefined, aAlloc.alloc(1)[0]!));
  const aTree2 = aP.project(aDoc2);
  // arrayStore's single "root" chunk is reported changed on ANY edit (see array-store.ts's
  // over-approximating changedChunks HINT), so the projector re-emits every AssembledBlock
  // (and thus every BlockNode) fresh -- not just the edited one. Spot-check two blocks far
  // from the edit to show the non-locality directly, not just infer it from the count below.
  expect(aTree2.children[0]).not.toBe(aTree1.children[0]);
  expect(aTree2.children[39]).not.toBe(aTree1.children[39]);

  const aGen2 = reconcile(aRoot, aTree2, aGen1.nodeMap);
  expect(aGen2.touched).toBe(BLOCK_COUNT); // THE non-vacuity number: proves the counter CAN report N
  expect(aGen2.removed).toBe(0);

  // Correctness leg: both backends materialize the SAME projected content after the edit.
  for (let i = 0; i < BLOCK_COUNT; i++) {
    expect(aRoot.children[i]!.tagName).toBe(sRoot.children[i]!.tagName);
    expect(aRoot.children[i]!.textContent).toBe(sRoot.children[i]!.textContent);
  }
});

// FINDING (real, not fudged -- see the report): a mid-document split touches 3 blocks, not
// the 2 the brief predicted (split block + new block). A leaf overflow/split changes the
// store's chunk-id SET, which the projector treats as structural (projector.ts's pass-3
// `runFallback`); and `runFallback` conservatively marks the block that was `current`
// (the last one opened, i.e. the block immediately BEFORE the dirty chunk in doc order)
// dirty too, REGARDLESS of whether its own content actually changed -- see projector.ts's
// own comment on that branch: "whenever the chunk is dirty, the currently-open block must
// be marked dirty REGARDLESS of whether `leading` happens to be empty this call" (guarding
// against a chunk's leading-emptiness having flipped, which the fallback can't cheaply rule
// out without this over-approximation). Empirically confirmed by splitting at several
// interior indices (5, 15, 25, 39): all touch 3. Only a split of the very FIRST block (index
// 0, no predecessor to ripple into) touches 2, matching the brief's naive count -- included
// below as its own case so both numbers are pinned, not just asserted past.
test("Gate 3 -- split (interior block): inserting a paragraph marker mid-block touches 3 (preceding block conservatively re-dirtied + the split block patched + the new block created), removed 0", () => {
  const doc1 = sumTreeDoc();
  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  // Capture every original block's element BY ITS OWN key (data-z), not by array index --
  // the split inserts a new block, shifting every later block's INDEX by one, but a
  // reused element's IDENTITY (and its data-z key) doesn't move.
  const elsBeforeByKey = new Map(Array.from(root.children).map((el) => [el.getAttribute("data-z"), el]));
  expect(elsBeforeByKey.size).toBe(BLOCK_COUNT);

  const SPLIT_BLOCK = 15;
  const splitOffset = SPLIT_BLOCK * LEAF + 30; // an Enter-split caret well inside block 15's text
  const newMarkerId = pid("split", 0);
  const doc2 = applyOp(doc1, spliceAt(doc1, splitOffset, 0, [marker(newMarkerId, "paragraph")]));

  const tree2 = p.project(doc2);
  expect(tree2.children.length).toBe(BLOCK_COUNT + 1); // one block became two

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  // The real, verified number: block 14 (re-dirtied by the projector's conservative
  // predecessor-marking) + block 15 (the split block, patched) + the new block (created).
  expect(gen2.touched).toBe(3);
  expect(gen2.removed).toBe(0);
  expect(root.children.length).toBe(BLOCK_COUNT + 1);
  // EVERY original block's DOM element survives by reference (touched counts a content
  // patch, not necessarily a new element -- reconcile.ts's structural path reuses an
  // existing element whenever its data-z key still matches). Only the newly-inserted
  // block's key is genuinely absent from the "before" snapshot.
  for (const el of Array.from(root.children)) {
    const key = el.getAttribute("data-z")!;
    if (key === zid(newMarkerId)) continue; // the one genuinely new element
    expect(el).toBe(elsBeforeByKey.get(key));
  }
});

test("Gate 3b -- split at the FIRST block (no preceding block to conservatively re-dirty): touches exactly 2, matching the naive split model", () => {
  const doc1 = sumTreeDoc();
  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  const SPLIT_BLOCK = 0; // no `current` block open before the dirty chunk -- the ripple has nothing to hit
  const splitOffset = SPLIT_BLOCK * LEAF + 30;
  const newMarkerId = pid("split", 0);
  const doc2 = applyOp(doc1, spliceAt(doc1, splitOffset, 0, [marker(newMarkerId, "paragraph")]));

  const tree2 = p.project(doc2);
  expect(tree2.children.length).toBe(BLOCK_COUNT + 1);

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  expect(gen2.touched).toBe(2); // the split block (patched) + the new block (created) -- no predecessor to ripple into
  expect(gen2.removed).toBe(0);
});

test("Gate 4 -- merge: deleting a block's marker touches exactly 1 (surviving block patched), removes exactly 1 (merged-away element)", () => {
  const doc1 = sumTreeDoc();
  const p = projector();
  const tree1 = p.project(doc1);
  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  const MERGE_BLOCK = 25; // backspace-at-block-start on block 25: it merges into block 24
  const mergeOffset = MERGE_BLOCK * LEAF; // block 25's own marker's live offset
  const alloc = createAllocator("merge", 1000);
  const lid = alloc.alloc(1)[0]!;
  const doc2 = applyOp(doc1, spliceAt(doc1, mergeOffset, 1, undefined, undefined, undefined, lid));

  const tree2 = p.project(doc2);
  expect(tree2.children.length).toBe(BLOCK_COUNT - 1); // two blocks merged into one

  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  // Without `removed` counted separately, touched===1 on a merge would hide a real
  // structural DOM op (an element actually left the tree) -- this is why removed exists.
  expect(gen2.touched).toBe(1); // block 24 (the absorbing survivor), patched
  expect(gen2.removed).toBe(1); // block 25's element, removed
  expect(root.children.length).toBe(BLOCK_COUNT - 1);
});

test("Gate 5 -- non-successor full fallback: reconciling an unrelated doc B against A's nodeMap rebuilds cleanly, no stale reuse, no throw", () => {
  const p = projector();
  const docA = sumTreeDoc("base", BLOCK_COUNT);
  const treeA = p.project(docA);
  const root = document.createElement("div");
  const genA = reconcile(root, treeA, undefined);
  expect(genA.touched).toBe(BLOCK_COUNT);

  // doc B: a genuinely unrelated lineage -- fresh agent "other", different block count and
  // content, projected through the SAME projector session `p` (exercising the projector's
  // own cross-lineage handling, not just the view's reference-miss). None of B's ids overlap
  // A's, so none of its BlockNodes can be reference-equal to A's (asserted below).
  const otherRuns: Run[] = [
    marker(pid("other", 0), "heading"), text(pid("other", 1), "intro"),
    marker(pid("other", 20), "paragraph"), text(pid("other", 21), "one"),
    marker(pid("other", 40), "paragraph"), text(pid("other", 41), "two"),
  ];
  const docB: Doc = { store: sumTree(otherRuns), markOps: [], unplaced: new Map() };

  const treeB = p.project(docB);
  expect(treeB.children.length).toBe(3);
  const aBlocks = new Set<BlockNode>(rootBlocks(treeA));
  for (const b of rootBlocks(treeB)) expect(aBlocks.has(b)).toBe(false); // no reference overlap with A

  const genB = reconcile(root, treeB, genA.nodeMap); // prev is A's nodeMap -- deliberately mismatched lineage
  expect(genB.touched).toBe(treeB.children.length); // every one of B's blocks is "new" -- full fallback
  expect(genB.removed).toBe(BLOCK_COUNT); // every one of A's stale elements removed, none reused

  expect(root.children.length).toBe(3);
  expect(root.children[0]!.tagName).toBe("H1");
  expect(root.children[0]!.textContent).toBe("intro");
  expect(root.children[1]!.tagName).toBe("P");
  expect(root.children[1]!.textContent).toBe("one");
  expect(root.children[2]!.textContent).toBe("two");
});

test("Gate 6 -- flat-corpus child-descent guard: domPointToOffset never hits the container-addressed throw (no container blocks in the flat corpus)", () => {
  const doc = sumTreeDoc("base", BLOCK_COUNT);
  const p = projector();
  const tree = p.project(doc);
  const { map } = render(doc, tree);

  expect(map.blocks.size).toBe(BLOCK_COUNT);
  for (const [el, entry] of map.blocks) {
    // Every block-content position, element-addressed: domOffset from 0 through (and one
    // past) the block's own inline count. The flat corpus is all leaf `paragraph` blocks
    // (no `list`/`blockquote` containers), so selection.ts's `hasChildBlocks` check is
    // always false and the M3.0 container-element-addressed throw can never fire here --
    // documenting that nested-selection resolution (child descent) is deferred to M3.1c.
    for (let domOffset = 0; domOffset <= entry.inlines.length + 1; domOffset++) {
      expect(() => domPointToOffset(doc, map, el, domOffset)).not.toThrow();
    }
    // Every text-node-addressed position too, for completeness.
    for (const inl of entry.inlines) {
      for (let o = 0; o <= inl.len; o++) {
        expect(() => domPointToOffset(doc, map, inl.node, o)).not.toThrow();
      }
    }
  }
});
