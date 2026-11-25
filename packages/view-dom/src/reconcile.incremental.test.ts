// @vitest-environment jsdom
import { expect, test } from "vitest";
import { sumTree, marker, text, pid, spliceAt, applyOp, createAllocator, type Doc } from "@zettel/model";
import { projector } from "@zettel/projection";
import { reconcile } from "./reconcile.js";
import { rootBlocks } from "@zettel/projection";

// Three flat paragraphs on a sumTree-backed doc, each block sized to EXACTLY fill its own
// 64-position sumTree leaf (marker + 63-char text = 64 atoms = LEAF_TARGET; see
// packages/model/src/sumtree.ts and the identical fixture rationale in
// packages/projection/src/projection-incremental.test.ts). This is load-bearing, not
// cosmetic: sumTree is what gives the store chunk identity a projector() session keys its
// cache on, and dirtying is PER-CHUNK -- if all three small blocks shared one leaf (as they
// would with short text), editing any one of them would dirty the whole chunk and every
// block's BlockNode would be rebuilt, defeating the very reference-stability this reconcile
// path depends on.
const threeParagraphDoc = (): Doc => ({
  store: sumTree([
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "a".repeat(63)),
    marker(pid("base", 64), "paragraph"), text(pid("base", 65), "b".repeat(63)),
    marker(pid("base", 128), "paragraph"), text(pid("base", 129), "c".repeat(63)),
  ]),
  markOps: [],
  unplaced: new Map(),
});

test("reference-skip: editing block 2's text only touches block 2; blocks 1 and 3 keep their elements", () => {
  const doc1 = threeParagraphDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);
  expect(gen1.touched).toBe(3);
  expect(gen1.removed).toBe(0);

  const block1El = root.children[0]!;
  const block2El = root.children[1]!;
  const block3El = root.children[2]!;

  // Text edit inside block 2 ONLY: delete one character at offset 70 (five characters into
  // block 2's "b" run, which spans offsets 65..127), derived from doc1 via applyOp/spliceAt
  // (forward lineage, livenessId minted the way input.ts mints one for every delete) so the
  // projector's cache stays valid. A same-length-preserving delete (as opposed to an insert)
  // is load-bearing here too: block 2's marker+text is sized to EXACTLY fill its 64-position
  // leaf, so an INSERT would overflow it and force a leaf split -- a structural change that
  // (correctly) dirties neighboring chunks and would defeat the very reference-stability this
  // test is checking. A delete only shrinks the leaf, which needs no split.
  const alloc = createAllocator("edit", 1000);
  const lid = alloc.alloc(1)[0]!;
  const splice = spliceAt(doc1, 70, 1, undefined, undefined, undefined, lid);
  const doc2 = applyOp(doc1, splice);

  const tree2 = p.project(doc2);
  // Sanity: the projector actually reused blocks 1 and 3's BlockNode objects (the precondition
  // for the reference-skip -- if this ever fails, the test below would pass for the wrong reason).
  expect(tree2.children[0]).toBe(tree1.children[0]);
  expect(tree2.children[2]).toBe(tree1.children[2]);
  expect(tree2.children[1]).not.toBe(tree1.children[1]);

  const gen2 = reconcile(root, tree2, gen1.nodeMap);

  expect(gen2.touched).toBe(1);
  expect(gen2.removed).toBe(0);
  expect(root.children[0]!).toBe(block1El);
  expect(root.children[2]!).toBe(block3El);
  expect(root.children[1]!.textContent!.length).toBe(62); // 63 minus the deleted char
});

test("first mount (prev undefined): every block renders fresh, touched === blockCount, removed === 0", () => {
  const doc1 = threeParagraphDoc();
  const p = projector();
  const tree1 = p.project(doc1);

  const root = document.createElement("div");
  const gen1 = reconcile(root, tree1, undefined);

  expect(gen1.touched).toBe(3);
  expect(gen1.removed).toBe(0);
  expect(gen1.nodeMap.size).toBe(3);
  for (const b of rootBlocks(tree1)) expect(gen1.nodeMap.has(b)).toBe(true);
});
