// @vitest-environment jsdom
//
// THE HEADLINE, ASSERTED. `hasChildBlocks` walked every run in the record and called
// `infoForMarker` per live marker, and `infoForMarker` -> `blockInfoForMarker` did
// `[...doc.store.runs()].find(...)` to fetch the run for a marker id it had just been HANDED --
// while its own caller (`blockInfo`) had already computed that bound via `store.blockAt` and
// thrown it away. One Enter inside a blockquote therefore materialised the whole record once per
// marker: O(record^2), on a keypress path.
//
// COUNTED, NEVER TIMED. This repo has no wall-clock assertions and does not gain one here (see
// vitest.config.ts's timeout comment, and ADR 022's enforcement clause: a bound "cannot hide
// behind a fast machine", and equally cannot be *convicted* by a busy one).
//
// ── WHAT THIS GATE OBSERVES, AND WHY IT IS NOT JUST `runs()` ──────────────────────────────────
//
// A boundedness gate must observe EVERY container the closure can reach, not the one the current
// implementation happens to use. This exact gate class has failed twice on this branch by
// watching too narrow a door -- once counting `Map` operations while the closure still held a
// `Doc`, so an injected `store.runs()` walk left it green. So this one instruments BOTH store
// iterators:
//
//   * `runs()`   -- the unbounded door. Deliberately asserted at EXACTLY ZERO calls: after the
//                   migration no function on this path may touch it at all, at any size.
//   * `runsFrom(id)` -- the BOUNDED door (`blockSpan` arrives through it). Legitimate, but it is
//                   an iterator, and a walk injected through it would be just as unbounded as one
//                   through `runs()`. So its yielded runs are counted too, and the gate asserts
//                   the TOTAL number of runs visited is IDENTICAL at 8, 64 and 512 blocks. A
//                   constant is a constant regardless of which door it came through; anything
//                   that reads the record shows up as a difference between the three sizes.
//
// ── AND WHAT IT DELIBERATELY DOES **NOT** OBSERVE. READ THIS BEFORE QUOTING A NUMBER. ─────────
//
// The principle stated three paragraphs up is not honoured in full here, and the exception is
// LOAD-BEARING rather than an oversight -- closing it would go RED today, on debt that is neither
// this task's nor Task 9's. Two containers are left uncounted on purpose:
//
//   * `chunks()` is re-bound to the UNCOUNTED base (see `instrument` below).
//   * SUCCESSOR stores are never wrapped. `applySplice` returns the BASE store's successor, so
//     the instant the Enter COMMITS, every subsequent read in the keystroke happens on a plain,
//     un-instrumented object and is invisible to these counters.
//
// So the numbers below are the cost of THE MIGRATED BLOCK-STRUCTURE FUNCTIONS -- everything the
// input loop reads to DECIDE what the Enter means, which is the whole of what this task changed
// -- and NOT the cost of the keystroke. Measured with a harness that wraps successors
// recursively and counts `chunks()`, one Enter, WARM memo, 512 blocks, the keystroke also pays:
//
//   * 1,027 runs through one full `runs()` walk -- `enumerateHostBindings` (this file), reached
//     via `refreshCellLayer` -> `ensureCells` on `ctx.onCommitted`.
//   * 513 chunks through one full `chunks()` walk -- `projectBase` (packages/projection).
//
// NEITHER IS REMOVED BY TASK 9. They are unconditional record walks on the commit/render half of
// the keystroke (audit rows 5 and 6), not memo misses, so no hint chain touches them. Anyone
// widening this gate to cover them must expect red and must be holding a slice that fixes them.
//
// ── AND A THIRD LINEAR TERM, WHICH NO WIDENING OF THIS GATE WOULD EVER REACH ──────────────────
//
// The two above are record walks through doors this gate CHOOSES not to watch. This one is
// invisible to the gate's whole instrument: `foldTxn` (model/src/reading-index.ts) copies the
// entire `byMarker` Map and re-derives `childCounts` over it -- both O(markers) -- once per
// FOLDED transaction, and a Map copy calls neither `runs()` nor `runsFrom()`. Every counter below
// stays at its constant while that term grows with the marker count.
//
// It is on the keypress path as of Task 9 (every `beforeinput` requests a Reading; every commit
// mints a new store; so every keystroke folds). Task 4 deferred optimising it while it was NOT on
// that path and the deferral still stands -- the fix is named at `childCounts`'s declaration --
// but its stated ground has expired, and an undisclosed linear term behind a gate titled after
// the milestone's boundedness headline is exactly the shape this file's own header warns about.
// Disclosed here and at `indexFor`'s header (model/src/reading.ts); until a counter watches it,
// those two comments are the whole of the disclosure.
//
// WHAT TASK 9 DID REMOVE, in the same harness, re-measured after it landed: the SECOND and every
// later keystroke used to cost 2 `runs()` calls and ~2,057 runs visited -- the walk above plus a
// `recomputeIndex` behind a Reading memo that had never seen the store the previous commit
// produced. It now costs 1 call and ~1,029. The FIRST keystroke is unchanged at 2 calls / 2,052
// and always will be: nothing is memoized yet, so there is no entry for a chain to be folded onto.
// The gate for that is `reading-probe-chain.test.ts`, which counts the reading sink rather than
// these iterators.
//
// This exception is stated HERE, in the comment that declares the opposite principle, rather than
// left to be rediscovered -- an unstated exception to a stated rule is how a gate quietly starts
// certifying less than its own header claims.
import { test, expect, beforeEach, afterEach } from "vitest";
import {
  doc, pid, text, marker, inlineObject, sumTree, materialize, readingOf, debugSetReadingFallbackSinkForTest,
  type Doc, type Run, type RunStore, type PositionId, type Chunk,
} from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountHandle } from "./mount.js";

// The aged-record shape (packages/fuzz/src/aged-record.ts), copied rather than imported for the
// same reason setdoc-scaling.test.ts copies it: @zettel/fuzz is not a dependency of this package.
// Block 0 is a LEAF BLOCKQUOTE -- the one block type whose Enter routes through `hasChildBlocks`
// (mount.ts's split fold, the `bi.type === "blockquote"` arm). Every other block is a root-level
// paragraph, which is what makes the record's SIZE the only thing changing across the sweep.
const BLOCK_TEXT_LEN = 63;
const POSITIONS_PER_BLOCK = BLOCK_TEXT_LEN + 1; // marker(1) + text(63) = 64 = the SumTree LEAF_TARGET
const quoteLedRecord = (blocks: number): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < blocks; i++) {
    const base = i * POSITIONS_PER_BLOCK;
    runs.push(marker(pid("aged", base), i === 0 ? "blockquote" : "paragraph"));
    runs.push(text(pid("aged", base + 1), "x".repeat(BLOCK_TEXT_LEN)));
  }
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
};

interface Counts { runsCalls: number; runsVisited: number; runsFromCalls: number; runsFromVisited: number }

// A store that reports what was actually ITERATED, not merely what was asked for: the counters
// tick per YIELDED run, so a caller that opens an iterator and abandons it after one step is not
// charged for the whole record (and, more to the point, one that drains it IS).
//
// THE TWO BLIND SPOTS ARE HERE, and the header above says what they cost: `chunks()` passes
// through to the uncounted base, and `applySplice`/`replaceRun` are NOT overridden, so the
// successor store this Enter commits into is the base's own -- unwrapped, unobserved. What
// survives the commit boundary is therefore not measured by these counters at all.
const instrument = (base: RunStore): { store: RunStore; counts: Counts } => {
  const counts: Counts = { runsCalls: 0, runsVisited: 0, runsFromCalls: 0, runsFromVisited: 0 };
  function* tally<T>(it: Iterable<T>, tick: () => void): Generator<T> {
    for (const x of it) { tick(); yield x; }
  }
  const store: RunStore = {
    ...base,
    // Explicit pass-through, NOT counted -- see the header's exception paragraph. Re-bound rather
    // than left to the spread so this line exists to carry that note.
    chunks: (): Iterable<Chunk> => base.chunks(),
    runs: (): Iterable<Run> => { counts.runsCalls++; return tally(base.runs(), () => { counts.runsVisited++; }); },
    runsFrom: (id: PositionId): Iterable<Run> => {
      counts.runsFromCalls++;
      return tally(base.runsFrom(id), () => { counts.runsFromVisited++; });
    },
  };
  return { store, counts };
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// Caret at the very end of the leading blockquote's own text, then one Enter -- the gesture that
// routes through every function this task migrated: `blockInfo(lo)` resolves the blockquote and
// the split fold asks `hasChildBlocks`. What comes back is what the DECISION half of that
// keystroke read; the commit/render half is out of these counters' sight (file header).
const enterAtEndOfLeadingQuote = (blocks: number, prime: boolean): Counts => {
  const bare = quoteLedRecord(blocks);
  const { store, counts } = instrument(bare.store);
  const d: Doc = { ...bare, store };
  handle = mount(root, d);

  // PRIMING THE READING MEMO IS PART OF THE MEASUREMENT, NOT A CHEAT -- and the un-primed number
  // is measured too (see the second test below). `readingOf` memoizes on the store OBJECT
  // (WeakMap, reading.ts), so this is the SAME entry the keystroke will hit; since Task 9 wired
  // the commit seam, it is also what the PREVIOUS keystroke's own hint chain now brings about
  // without a test asking -- this line stands in for a keystroke that already happened. What is
  // being isolated here is the MIGRATED BLOCK-STRUCTURE FUNCTIONS' own cost -- not the
  // keystroke's; see the file header for what else the keystroke pays and why it is not counted.
  // The `recomputeIndex` walk behind a cold memo is a different debt (`cold-start`/
  // `foreign-lineage`, reading.ts's reason table); charging it to `hasChildBlocks` would make this
  // gate unable to tell the two apart -- which is precisely the confusion it exists to prevent.
  if (prime) readingOf(handle.getDoc());

  const quote = root.querySelector("blockquote");
  if (quote === null) throw new Error("fixture did not render a blockquote");
  const walker = document.createTreeWalker(quote, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode() as Text | null;
  if (textNode === null) throw new Error("expected a text node inside the blockquote");
  const range = document.createRange();
  range.setStart(textNode, BLOCK_TEXT_LEN);
  range.collapse(true);
  const sel = window.getSelection();
  if (sel === null) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  counts.runsCalls = 0; counts.runsVisited = 0; counts.runsFromCalls = 0; counts.runsFromVisited = 0;
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
  return counts;
};

const SIZES = [8, 64, 512] as const;

test("the migrated block-structure functions never materialise the record, at any record size", () => {
  const measured = SIZES.map((blocks) => ({ blocks, counts: enterAtEndOfLeadingQuote(blocks, true) }));

  for (const { blocks, counts } of measured) {
    // The unbounded door, shut. Not "few calls" -- none.
    expect(counts.runsCalls, `record of ${blocks} blocks called store.runs() before the commit`).toBe(0);
  }
  // And the bounded door stayed bounded: the SAME number of runs visited at 8, 64 and 512 blocks.
  // Any read of the record -- through `runs()`, through a `runsFrom` walked past its own block, or
  // through anything else that iterates -- is a difference between these three numbers.
  const visited = measured.map(({ counts }) => counts.runsVisited + counts.runsFromVisited);
  expect(
    new Set(visited).size,
    `runs read by the migrated block-structure functions grew with the record: ${measured.map(({ blocks }, i) => `${blocks}->${visited[i]}`).join(", ")}`,
  ).toBe(1);
});

// THE READING LAYER'S OWN RESIDUAL, MEASURED RATHER THAN ASSUMED. Un-primed -- which was every
// keystroke until Task 9, and is now only the FIRST one -- the first `readingOf` against a store
// the memo has never seen pays ONE `recomputeIndex` walk. This test pins that it is ONE walk,
// linear in the record and not quadratic.
//
// IT IS STILL TRUE AFTER TASK 9, and deliberately so: a hint repairs a miss by folding onto a
// memoized entry, and on the very first read of a freshly-mounted record there is no entry to fold
// onto. That is `cold-start`, it is legitimate, and no chain can remove it. What Task 9 removed is
// the repeat -- see this file's header for the re-measured steady-state numbers, and
// `reading-probe-chain.test.ts` for the gate that pins them.
//
// The commit/render walks named in this file's header (`enumerateHostBindings`, `projectBase`) are
// unconditional, are not memo misses, and survive this whole milestone -- they are simply
// invisible to these counters, which is why the header says so out loud.
test("un-primed, the block-structure path pays exactly one record walk -- linear, not quadratic", () => {
  const measured = SIZES.map((blocks) => ({ blocks, counts: enterAtEndOfLeadingQuote(blocks, false) }));
  for (const { blocks, counts } of measured) {
    expect(counts.runsCalls, `record of ${blocks} blocks walked the record more than once`).toBe(1);
    // 2 runs per block (marker + text), visited exactly once.
    expect(counts.runsVisited, `record of ${blocks} blocks visited an unexpected number of runs`).toBe(blocks * 2);
  }
});

// WHY `isBlockEmpty` DID NOT MOVE TO `blockSpan`, PINNED RATHER THAN ARGUED.
//
// The migration plan proposed `blockSpan(markerId).text === ""` for `isBlockEmpty`. It is a
// DIFFERENT predicate, and this test is the counterexample: `BlockSpan` carries the block's TEXT,
// while an island or inline-object occupies an offset and contributes no text (reading.ts's
// `spanFrom`, the same rule as segment.ts). So a list item whose only content is one of those has
// `text === ""` -- "empty" -- while the adjacency predicate `isBlockEmpty` has always answered
// says it has content. The two route Enter to opposite branches, and the branch `text === ""`
// picks is `emptyExit`, which RETIRES the item's marker: an Enter after an image would delete the
// block holding it.
//
// `BlockSpan` has no field that would let a caller tell the two apart -- there is no position
// count on it, only `text` -- so the fix is not "read a different field", it is that this question
// is not one `blockSpan` answers. `isBlockEmpty` therefore kept its adjacency semantics and
// changed only which DOOR it reads them through: `runsFrom(markerId)` (bounded, starts at the
// block's own marker) instead of `[...runs()]` (the whole record, to find where to start).
//
// This is a GESTURE test, not an argument: it goes red under the plan's `text === ""` body (the
// second item exits the list instead of continuing it, and its marker is retired), and green under
// the adjacency predicate. The `blockSpan` assertion at the end pins WHY, so a future reader does
// not have to re-derive it.
//
// NOTE ON THE FIXTURE'S IDS: a text run occupies ONE POSITION PER CHARACTER, and their ids are
// derived by counting up from the run's own id -- so `text(pid("l",2), "first")` owns l:2..l:6 and
// a later `marker(pid("l",3))` is an id COLLISION, not a distinct marker. The counters below are
// spaced by 10 for that reason. (Measured the hard way: a colliding first draft of this fixture
// made `runsFrom(item)` yield the PRECEDING text run and the caret resolve into the wrong block,
// which reads exactly like a `runsFrom` contract violation and is not one.)
test("Enter in a list item holding only an inline-object continues the list -- it does not exit it", () => {
  const L = pid("l", 0);
  const ITEM = pid("l", 30);
  const d = doc(
    marker(L, "list"),
    marker(pid("l", 10), "list-item", {}, L),
    text(pid("l", 20), "first"),
    marker(ITEM, "list-item", {}, L),
    inlineObject(pid("l", 40), "chip"),
  );
  handle = mount(root, d);

  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  // The inline-object renders as one placeholder text node ("￼", render.ts) -- one DOM char for
  // its one model position. The caret goes after it: the end of a NON-empty block.
  const textNode = items[1]!.firstChild as Text | null;
  if (textNode === null) throw new Error("expected the inline-object's placeholder text node");
  const range = document.createRange();
  range.setStart(textNode, textNode.data.length);
  range.collapse(true);
  const sel = window.getSelection();
  if (sel === null) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));

  expect(root.querySelectorAll("li"), "the item was treated as EMPTY and exited the list").toHaveLength(3);
  expect(
    [...root.children].filter((el) => el.tagName === "P"),
    "an emptyExit dropped a paragraph beside the list",
  ).toHaveLength(0);
  expect(root.querySelectorAll("li")[1]!.textContent, "the inline-object left its own item").toBe("￼");

  // And the reason the two predicates differ, stated where it can go stale visibly: the block
  // whose Enter just continued the list has EMPTY TEXT.
  expect(readingOf(d).blockSpan(ITEM)?.text, "BlockSpan grew a way to see non-text content -- revisit isBlockEmpty").toBe("");
});

// `onEmptyLastLine` MOVED TO `blockSpanAt`, AND ITS SECOND HALF HAD NO GATE.
//
// The migrated body is `within > 0 && within === span.text.length && span.text.endsWith("\n")`.
// The old body asked two things -- "the char before the caret is a newline" AND "nothing but the
// block's own end follows" -- and the two conjuncts above are how those read off a BlockSpan.
// Measured on this branch: DELETING the `within === span.text.length` conjunct left the entire
// view-dom suite green (433/433), including mount.fence-enter.test.ts, whose four cases all place
// the caret in a fence whose text does NOT end in a newline -- so the block-level `endsWith` alone
// happened to answer correctly for every one of them. That is a gate-shaped hole, not a passing
// grade, and this is the case that fills it: a caret in the MIDDLE of a fence whose LAST line is
// empty. Without the length conjunct the fence's own trailing newline is read as though the caret
// stood on it, and an Enter two characters in exits the fence.
test("Enter mid-fence does not exit it just because the fence's LAST line is empty", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "code"),
    text(pid("a", 1), "ab\n"),
    marker(pid("a", 500), "paragraph"),
    text(pid("a", 501), "after"),
  ), { agent: "v" });

  // Offset 2: between "a" and "b", nowhere near the empty last line.
  const pre = root.querySelector("pre");
  if (pre === null) throw new Error("fixture did not render a fence");
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode() as Text | null;
  if (textNode === null) throw new Error("expected the fence's text node");
  const range = document.createRange();
  range.setStart(textNode, 1);
  range.collapse(true);
  const sel = window.getSelection();
  if (sel === null) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));

  expect(materialize(handle.getDoc()), "the Enter split the fence instead of adding a line").toBe(" a\nb\n after");
  expect(project(handle.getDoc()).children.filter((b) => b.blockType === "code")).toHaveLength(1);
  expect(root.querySelectorAll("pre")).toHaveLength(1);
});

// `readingOf` must stay a LOOKUP, not a BUILD -- the whole memo argument (reading.ts's header)
// rests on it, and this is the view-dom-side control on that claim: repeated readings of the SAME
// doc report no fallback at all.
test("readingOf looks up rather than builds", () => {
  const d = quoteLedRecord(64);
  readingOf(d); // prime
  let recomputes = 0;
  const restore = debugSetReadingFallbackSinkForTest(() => { recomputes++; });
  try {
    for (let i = 0; i < 100; i++) readingOf(d).blockAt(1);
  } finally {
    restore();
  }
  expect(recomputes, "readingOf is building, not looking up").toBe(0);
});
