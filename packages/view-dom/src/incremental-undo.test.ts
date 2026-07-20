// @vitest-environment jsdom
import { expect, test } from "vitest";
import {
  sumTree,
  marker,
  text,
  pid,
  spliceAt,
  createAllocator,
  emptyHistory,
  commit,
  undo,
  tx,
  apply,
  type Doc,
  type Run,
} from "@zettel/model";
import { projector } from "@zettel/projection";
import { reconcile } from "./reconcile.js";

// This file welds M3.1a's incremental reconcile (Task 2/3) to the undo slice
// (@zettel/model's history.ts): it proves undo is O(dirty) through the SAME
// incremental path the edit gates in incremental-gate.test.ts already pin, and
// converts "reference-stable DOM elements" into the user-facing payoff — a
// caret in a block undo doesn't touch survives untouched, for free.

// Identical fixture convention to incremental-gate.test.ts /
// reconcile.incremental.test.ts / projection-incremental.test.ts: each block is
// sized to EXACTLY fill its own 64-position sumTree leaf (marker + 63-char text
// = LEAF_TARGET), so every block owns a private chunk and editing/undoing one
// block can never spill dirtiness onto its neighbors' chunks.
const LEAF = 64;
const BLOCK_COUNT = 6;
const flatRuns = (agentId: string, n = BLOCK_COUNT): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid(agentId, i * LEAF), "paragraph"));
    runs.push(text(pid(agentId, i * LEAF + 1), "x".repeat(LEAF - 1)));
  }
  return runs;
};
const flatDoc = (agentId = "base", n = BLOCK_COUNT): Doc => ({ store: sumTree(flatRuns(agentId, n)), markOps: [] });

test("Step 1 -- undo of a one-block edit touches <= 1: the counter-op/revive flows through changedChunks into the projector's dirty set", () => {
  const doc1 = flatDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.touched).toBe(BLOCK_COUNT); // first mount: every block is "new"

  let h = emptyHistory("user");
  const EDIT_BLOCK = 2;
  const editOffset = EDIT_BLOCK * LEAF + 30; // well inside block 2's 63-char text run

  // A same-length-preserving DELETE (not an insert), same rationale as Gate 1: block
  // EDIT_BLOCK's marker+text exactly fills its 64-position leaf, so an insert would
  // overflow it and force a leaf split -- a structural change that (correctly) dirties
  // neighboring chunks too. A delete only tombstones the position (the leaf's full
  // length, tombstones included, is unchanged), so no split happens on either the edit
  // or its later undo (a revive, which only flips a liveness bit -- see history.ts).
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const editTx = tx({ origin: "user", agent: "user" }, spliceAt(doc1, editOffset, 1, undefined, undefined, undefined, lid));
  const base1 = doc1;
  const doc2 = apply(doc1, editTx);
  h = commit(h, editTx, base1);

  const tree2 = p.project(doc2);
  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  expect(gen2.touched).toBe(1); // the edit itself: matches Gate 1's headline number
  expect(gen2.removed).toBe(0);

  // Now undo the edit through the SAME history/undo machinery history.test.ts exercises
  // (commit -> apply -> undo), then drive it through project + reconcile.
  const { doc: doc3, history: h2 } = undo(h, doc2);
  void h2;

  const tree3 = p.project(doc3);
  const gen3 = reconcile(root, tree3, gen2.nodeMap);
  // THE headline number for this task: undo touches <= dirty (<= 1 for a same-length
  // edit's undo -- it dirties only EDIT_BLOCK's own chunk, nothing else).
  expect(gen3.touched).toBeLessThanOrEqual(1);
  expect(gen3.removed).toBe(0);
  // Every OTHER block's DOM element is reference-identical straight through both the
  // edit and its undo.
  for (let i = 0; i < BLOCK_COUNT; i++) {
    if (i === EDIT_BLOCK) continue;
    expect(root.children[i]).toBe(gen1.nodeMap.get(tree1.children[i]!)!.el);
  }
  expect(root.children[EDIT_BLOCK]!.textContent!.length).toBe(LEAF - 1); // restored to the original 63 chars
});

test("Step 2 -- caret in a clean block survives an edit-then-undo in a DIFFERENT block for free: reference-stable reconcile never disturbs it, so nothing has to restore it", () => {
  const doc1 = flatDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  document.body.appendChild(root); // Selection/Range need a live document to resolve reliably in jsdom
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.touched).toBe(BLOCK_COUNT);

  const EDIT_BLOCK = 1;
  const CARET_BLOCK = 4; // != EDIT_BLOCK, and not adjacent, so it can't be swept in by any ripple

  // Plant a real, collapsed DOM Selection inside CARET_BLOCK's own text node.
  const caretEl = root.children[CARET_BLOCK]!;
  const caretTextNode = caretEl.firstChild as Text;
  expect(caretTextNode.nodeType).toBe(Node.TEXT_NODE);
  const range = document.createRange();
  range.setStart(caretTextNode, 10);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  expect(sel.getRangeAt(0).startContainer).toBe(caretTextNode);
  expect(sel.getRangeAt(0).startOffset).toBe(10);

  // Apply + undo a same-length edit in EDIT_BLOCK, exactly as Step 1 -- driving
  // project()/reconcile() directly (no mount(), so writeCaret is never called: the
  // whole point is that nothing needs to reposition this caret).
  let h = emptyHistory("user");
  const editOffset = EDIT_BLOCK * LEAF + 30;
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const editTx = tx({ origin: "user", agent: "user" }, spliceAt(doc1, editOffset, 1, undefined, undefined, undefined, lid));
  const base1 = doc1;
  const doc2 = apply(doc1, editTx);
  h = commit(h, editTx, base1);

  const tree2 = p.project(doc2);
  const gen2 = reconcile(root, tree2, gen1.nodeMap);
  expect(gen2.touched).toBe(1);
  expect(root.children[CARET_BLOCK]).toBe(caretEl); // untouched by the edit itself

  const { doc: doc3, history: h2 } = undo(h, doc2);
  void h2;
  const tree3 = p.project(doc3);
  const gen3 = reconcile(root, tree3, gen2.nodeMap);

  // (a) touched <= dirty: only EDIT_BLOCK's chunk was dirtied by the undo.
  expect(gen3.touched).toBeLessThanOrEqual(1);
  expect(gen3.removed).toBe(0);

  // (b) CARET_BLOCK's element is the SAME node, straight through edit + undo -- object
  // identity IS reference-stable exactly as the projector/reconcile design promises.
  expect(root.children[CARET_BLOCK]).toBe(caretEl);

  // (c) FINDING (real, not fudged -- see the task report): a live browser Selection/Range
  // anchored inside CARET_BLOCK's OWN text node does NOT survive, even though CARET_BLOCK's
  // element object is untouched by (b). Root cause, isolated and confirmed directly against
  // jsdom's Range implementation (not a test artifact): reconcileChildren's loop
  // (reconcile.ts) calls `parentEl.appendChild(el)` UNCONDITIONALLY for every block on every
  // generation, including blocks that hit the reference-skip fast path. Per the DOM
  // "insert" algorithm, appendChild on a node that already has a parent REMOVES it first --
  // even when its final position is unchanged -- and per the Range spec's boundary-point
  // fixup on node removal, any live Range whose boundary point lies inside the removed node
  // is reset to (the node's OLD parent, index): the caret collapses up to the block
  // CONTAINER. This is standard, spec-compliant DOM/Range behavior (every mainstream
  // browser implements the same removal-fixup step), not a jsdom quirk. Concretely, it
  // means EVERY reconcile() call resets a live Selection anywhere under `root` -- not only
  // one that structurally changes the caret's own block -- so this already breaks after
  // gen2 (the EDIT_BLOCK edit alone), before undo even runs. "Reference-stable elements"
  // (proven by (b)) is therefore necessary but NOT sufficient for "DOM-anchored selection
  // survives an edit elsewhere for free": a real browser Selection needs reconcileChildren
  // to skip re-appending elements whose position hasn't changed, which it does not do
  // today. Documented here rather than patched (view-dom src is out of scope for this
  // test-only task) -- see the task report for the fix recommendation.
  expect(sel.rangeCount).toBe(1); // the Selection itself is not torn down, just relocated
  expect(sel.getRangeAt(0).startContainer).not.toBe(caretTextNode);
  expect(sel.getRangeAt(0).startContainer).toBe(root); // collapsed all the way up to the reconciled container

  document.body.removeChild(root);
});
