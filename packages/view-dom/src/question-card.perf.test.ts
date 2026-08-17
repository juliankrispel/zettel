// @vitest-environment jsdom
//
// Task 6, Step 6b: THE SCALING PIN. Task 5's review measured a 60x-class full-render
// regression (7ms -> 432ms at 300 blocks / 200 marks) from `decorateQuestion` consulting the
// doc for every block before checking whether it was even a `list-item`; the fix was two
// doc-free pre-filters (render.ts's blockType guard + leaf guard). This pins the fix with a
// NUMBER, not a feeling, so the next per-block doc consultation reds a measurement rather than
// waiting for someone to notice the surface got slow. See task-6-brief.md's Step 6b.
//
// NOT A BENCHMARK. Absolute milliseconds are machine-dependent, so this asserts a RATIO
// against an undecorated render of a SAME-SIZE corpus, `arrayStore`-backed (`doc()`,
// deliberately -- see below) rather than a fixed ms budget.
import { expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "./render.js";

// Median of 10 timed runs after 3 warm-up runs -- a MEDIAN so one GC pause doesn't decide the
// number either way, and warm-up so the first call's JIT/allocation cost isn't what gets timed.
const time = (fn: () => void): number => {
  for (let i = 0; i < 3; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)]!;
};

const BLOCKS = 300;
const MARKS = 200;

// SAME SIZE, NO QUESTION MARKS: 300 flat paragraphs. `decorateQuestion`'s blockType guard
// (`b.blockType !== "list-item"`) rejects every one of them with ZERO doc cost -- this is as
// close to "the cost of rendering 300 blocks with nothing for decorateQuestion to do" as this
// surface has.
const plainCorpus = (): Doc => {
  const runs = [];
  for (let i = 0; i < BLOCKS; i++) {
    runs.push(marker(pid("s", i * 30), "paragraph"));
    runs.push(text(pid("s", i * 30 + 1), "paragraph text here, some words"));
  }
  return doc(...runs);
};

// SAME SIZE (300 blocks), but every block is a `list-item` -- so the blockType guard alone
// cannot reject any of them -- and 200 of the 300 carry a `kind=question` mark, matching the
// "300 blocks / 200 marks" shape the original regression was measured against.
//
// Every one of these 300 blocks is a LEAF (no nested option list) -- deliberately: a genuine,
// fully-structured question card has its own, LEGITIMATE extra rendering cost (the options
// loop, `markAuthorOf`, the recommended/chosen DOM nodes), and mixing that into this fixture
// would make a red here ambiguous between "the guards stopped filtering" and "the corpus grew
// real cards". A leaf `kind=question` mark is exactly what the leaf guard
// (`!wasQuestion && b.children.length === 0`) exists to reject at zero doc cost, same as
// Task 5's own finding that a checked-task reconcile (also always leaves) must cost zero
// `attributesAt` calls -- so this fixture isolates the GUARDS' own cost class, and nothing
// else.
const cardShapedCorpus = (): Doc => {
  const runs = [];
  for (let i = 0; i < BLOCKS; i++) {
    runs.push(marker(pid("s", i * 30), "list-item"));
    runs.push(text(pid("s", i * 30 + 1), "paragraph text here, some words"));
  }
  let d: Doc = doc(...runs);
  for (let i = 0; i < MARKS; i++) {
    const off = offsetOf(d, pid("s", i * 30))!;
    d = applyOp(d, addMark(d, off, off + 1, "kind", pid("m", i), "question"));
  }
  return d;
};

// THE FIXTURE IS `arrayStore`-BACKED (`doc()`), AND THIS IS THE WHOLE POINT OF THE PIN.
// Task 5's re-review measured the SAME corpus shape under both backends and the class differs
// by ~17x: `attributesAt` is `O(markOps) x cost(resolveAnchor)`, and `arrayStore`'s own
// `offsetOf`/`resolveAnchor` walk is a LINEAR SCAN OVER ALL RUNS, while `sumTree`'s is
// O(1)+O(leaf). `doc()` -- the fixture builder every other test in this package already uses
// -- is `arrayStore`, which is also the expensive case; a `sumTree` fixture would under-measure
// this class and pin almost nothing.
test("rendering N blocks does not consult the doc per block", () => {
  const plain = plainCorpus();
  const cards = cardShapedCorpus();
  const plainTree = project(plain);
  const cardsTree = project(cards);

  const withCards = time(() => render(cards, cardsTree));
  const plainMs = time(() => render(plain, plainTree));

  expect(withCards).toBeLessThan(plainMs * 3);
});
