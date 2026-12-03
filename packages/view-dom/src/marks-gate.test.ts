// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, sumTree, attributesAt, attrsEqual, type Attrs } from "@zettel/model";
import type { Run } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// Task 5: acceptance gates over Tasks 1-4 (render bold/italic, selection
// through marks, reconcile marked inline, format-toggle input). These are NOT
// red-first TDD -- they're ACCEPTANCE assertions against the already-landed
// feature; a failure here is a real defect in Tasks 1-4, not a spec to
// implement against. Reuses mount.marks.test.ts's format-gesture harness
// (selectRange/fireFormatBeforeInput), mount.undo.test.ts's real-dispatched
// beforeinput undo convention, and incremental-gate.test.ts's sumTree
// multi-block fixture convention for the touched===1 gate.

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// ---------------------------------------------------------------------------
// Shared harness -- mirrors mount.marks.test.ts / mount.undo.test.ts exactly.
// ---------------------------------------------------------------------------

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

// Selects [from,to) inside `node`'s own text content as a real DOM Selection.
const selectRangeIn = (node: Node, from: number, to: number): void => {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

// Selects the text node inside the mounted (sole) <p> from charOffset `from`
// to `to` -- for single-block docs only (mirrors mount.marks.test.ts). Only
// valid while the block's content is still ONE plain text node (i.e. before
// any mark has split it into <strong>/plain siblings).
const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  selectRangeIn(textNode, from, to);
};

// Selects the ENTIRE content of a block element, addressed by CHILD-NODE
// offsets on the block itself (not a single text node's char offsets) -- the
// element-addressed selection form domPointToOffset also supports (see
// incremental-gate.test.ts's Gate 6). Needed once a block's content is split
// across multiple children (e.g. <strong>abc</strong> + "defgh"), where no
// single text node spans the whole block anymore.
const selectWholeBlock = (p: HTMLElement): void => {
  const range = document.createRange();
  range.setStart(p, 0);
  range.setEnd(p, p.childNodes.length);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireFormatBeforeInput = (inputType: "formatBold" | "formatItalic"): void => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// Places a collapsed caret at (node, offset) and dispatches a real insertText
// beforeinput -- mirrors mount.undo.test.ts's fireBeforeInput, but addressed
// by an explicit DOM node (needed here since after bolding, a block's content
// is split across a <strong> text node and a plain sibling text node, not one
// single text node).
const fireInsertTextAt = (node: Node, offset: number, data: string): void => {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// Snapshots attributesAt for every offset in [lo,hi] (inclusive of hi, since
// half-open-range boundary checks read one-past-the-end too).
const snapshotAttrs = (d: ReturnType<typeof oneBlockDoc>, lo: number, hi: number): Attrs[] => {
  const out: Attrs[] = [];
  for (let o = lo; o <= hi; o++) out.push(attributesAt(d, o));
  return out;
};
const expectSnapshotsEqual = (a: Attrs[], b: Attrs[]): void => {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) expect(attrsEqual(a[i]!, b[i]!)).toBe(true);
};

// ---------------------------------------------------------------------------
// Gate 1 -- mark undo through the view (base-diff invert + partial-bold)
// ---------------------------------------------------------------------------

test("Gate 1a -- formatBold over a range, undo: attributesAt bit-identical to before, DOM <strong> gone", () => {
  handle = mount(root, oneBlockDoc("hello world"));
  const before = handle.getDoc();
  // Snapshot every offset in the doc (0 = marker .. 11 = one past the last char).
  const preSnapshot = snapshotAttrs(before, 0, 11);
  for (const a of preSnapshot) expect(a.bold).toBeUndefined(); // sanity: nothing bold yet

  selectRange(0, 5); // "hello" -> model [1,6)
  fireFormatBeforeInput("formatBold");
  expect(handle.getDoc()).not.toBe(before);
  expect(attributesAt(handle.getDoc(), 1).bold).toBe(true);
  expect(root.querySelector("strong")).not.toBeNull();

  handle.undo();

  const afterUndo = handle.getDoc();
  expectSnapshotsEqual(snapshotAttrs(afterUndo, 0, 11), preSnapshot);
  expect(attributesAt(afterUndo, 1).bold).toBeUndefined();
  expect(root.querySelector("strong")).toBeNull();
});

test("Gate 1b -- partial-bold: bolding an already-partially-bold range, then undo, restores ONLY the newly-bolded segment", async () => {
  handle = mount(root, oneBlockDoc("abcdefgh")); // model: 0=marker, 1..8="abcdefgh"

  // First format gesture: bold "abc" only (model [1,4)) -- its own committed unit.
  selectRange(0, 3);
  fireFormatBeforeInput("formatBold");
  const afterFirstBold = handle.getDoc();
  expect(attributesAt(afterFirstBold, 1).bold).toBe(true);
  expect(attributesAt(afterFirstBold, 2).bold).toBe(true);
  expect(attributesAt(afterFirstBold, 3).bold).toBe(true);
  expect(attributesAt(afterFirstBold, 4).bold).toBeUndefined();

  const snapshotAfterFirstBold = snapshotAttrs(afterFirstBold, 0, 8);

  // Two SEPARATE user gestures, not two signals of the same one -- flush the
  // microtask queue between them so the exactly-once `handled` guard (cleared
  // via queueMicrotask, by design: see mount.ts) has actually reset, exactly
  // as mount.marks.test.ts's own "dispatched again" test does.
  await Promise.resolve();

  // Second format gesture: select the WHOLE range "abcdefgh" (model [1,9)) --
  // NOT entirely bold (only "abc" is), so this ADDS bold across the whole
  // span rather than removing it (commands.ts's toggleMark: entirely-marked ->
  // remove, else -> add).
  selectWholeBlock(root.querySelector("p")!);
  fireFormatBeforeInput("formatBold");
  const afterSecondBold = handle.getDoc();
  for (let o = 1; o <= 8; o++) expect(attributesAt(afterSecondBold, o).bold).toBe(true);
  const strongAfterSecond = root.querySelector("strong");
  expect(strongAfterSecond).not.toBeNull();
  expect(strongAfterSecond?.textContent).toBe("abcdefgh");

  // Undo the SECOND gesture only: base-diff invert (diffMarks, mark-invert.ts)
  // emits corrections only over the sub-segments that actually CHANGED relative
  // to the pre-second-gesture doc -- "abc" (already bold) is untouched, "defgh"
  // (newly bolded) reverts.
  handle.undo();
  const afterUndo = handle.getDoc();
  expectSnapshotsEqual(snapshotAttrs(afterUndo, 0, 8), snapshotAfterFirstBold);
  expect(attributesAt(afterUndo, 1).bold).toBe(true); // "a" -- still bold (from the first gesture)
  expect(attributesAt(afterUndo, 3).bold).toBe(true); // "c" -- still bold
  expect(attributesAt(afterUndo, 4).bold).toBeUndefined(); // "d" -- newly-bolded segment, reverted
  expect(attributesAt(afterUndo, 8).bold).toBeUndefined(); // "h" -- newly-bolded segment, reverted

  // DOM confirms: exactly one <strong> left, covering only "abc".
  const strongs = root.querySelectorAll("strong");
  expect(strongs.length).toBe(1);
  expect(strongs[0]!.textContent).toBe("abc");
});

// ---------------------------------------------------------------------------
// Gate 2 -- expansion at a boundary (mark config bias)
//
// EMPIRICAL FINDING (see the report): the expanding edge rule (what the default
// schema gives bold) is
// `{ startBias: "after", endBias: "before" }`, which -- per anchorAt/resolveAnchor's
// actual formulas -- expands at BOTH the start and the end boundary of a bold
// run, not just the end. This matches marks.ts's own comment ("Expanding
// (bold-like): start binds 'after', end binds 'before'") and the
// earlier slice2-marks design doc ("bold (expands both edges)"), but
// contradicts the m3.2a design doc / this task's brief, which both assert the
// START boundary should NOT be bold. A `link`-config contrast (non-expanding:
// `{startBias:"before", endBias:"after"}`) inserted at the same two boundaries
// is NOT absorbed at either edge -- confirming the formula/gate logic here is
// right and the asymmetry is a genuine mark-config property, not a test bug.
// Gates below assert the REAL observed behavior at both boundaries, per this
// task's own instruction: if observed expansion differs from the
// stated bias, report the discrepancy rather than asserting a wrong
// expectation.
// ---------------------------------------------------------------------------

test("Gate 2a -- insert a char at the END of a bold run: absorbed into bold (expanding), rendered inside <strong>", async () => {
  handle = mount(root, oneBlockDoc("hello world"));
  selectRange(0, 5); // "hello" -> model [1,6)
  fireFormatBeforeInput("formatBold");
  expect(attributesAt(handle.getDoc(), 1).bold).toBe(true);
  expect(attributesAt(handle.getDoc(), 6).bold).toBeUndefined(); // the space, one past the bold run, not bold yet

  const strong = root.querySelector("strong");
  expect(strong).not.toBeNull();
  expect(strong!.textContent).toBe("hello");
  const strongText = strong!.firstChild!;

  await Promise.resolve(); // separate gesture -- let the exactly-once guard clear

  // Collapsed caret at the END of the bold text node ("hello"|" world") --
  // the model's end boundary of the bold run -- then type a char there.
  fireInsertTextAt(strongText, strongText.textContent!.length, "X");

  const d = handle.getDoc();
  // "hello" + "X" bolded, " world" not: the new char landed at model offset 6
  // (one past the original run's last char) and inherited bold.
  expect(attributesAt(d, 6).bold).toBe(true);
  const strongAfter = root.querySelector("strong");
  expect(strongAfter).not.toBeNull();
  expect(strongAfter!.textContent).toBe("helloX");
});

test("Gate 2b -- insert a char at the START of a bold run: ALSO absorbed into bold under the DEFAULT (both-edges-expanding) config, rendered inside <strong>", async () => {
  handle = mount(root, oneBlockDoc("hello world"));
  selectRange(0, 5); // "hello" -> model [1,6)
  fireFormatBeforeInput("formatBold");
  const strong = root.querySelector("strong")!;
  const strongText = strong.firstChild!;

  await Promise.resolve(); // separate gesture -- let the exactly-once guard clear

  // Collapsed caret at the very START of the bold text node -- the model's
  // start boundary of the bold run -- then type a char there.
  fireInsertTextAt(strongText, 0, "Y");

  const d = handle.getDoc();
  expect(attributesAt(d, 1).bold).toBe(true); // the new "Y" -- absorbed (both-edges-expanding default config)
  expect(attributesAt(d, 2).bold).toBe(true); // the original "h" -- still bold, unmoved
  const strongAfter = root.querySelector("strong");
  expect(strongAfter).not.toBeNull();
  expect(strongAfter!.textContent).toBe("Yhello");
});

// ---------------------------------------------------------------------------
// Gate 3 -- incremental: a single-block format toggle touches exactly 1
// ---------------------------------------------------------------------------

const BLOCK_COUNT = 10;
const LEAF = 64; // marker(1) + text(63) == sumTree's LEAF_TARGET -- one private leaf per block

// Mirrors incremental-gate.test.ts's flatRuns/sumTreeDoc fixture convention:
// BLOCK_COUNT flat paragraph blocks, each sized to exactly fill its own
// sumTree leaf, so a single block's edit dirties only that block's chunk.
const flatRuns = (peerId: string, n = BLOCK_COUNT): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid(peerId, i * LEAF), "paragraph"));
    runs.push(text(pid(peerId, i * LEAF + 1), "x".repeat(LEAF - 1)));
  }
  return runs;
};
const sumTreeDoc = () => ({ store: sumTree(flatRuns("base")), markOps: [] });

test("Gate 3 -- sumTree multi-block doc, single-block format toggle: touched===1, other blocks' elements reference-stable", () => {
  handle = mount(root, sumTreeDoc());
  expect(handle.touched()).toBe(BLOCK_COUNT); // initial mount: every block is "new"
  expect(root.children.length).toBe(BLOCK_COUNT);

  const elsBefore = Array.from(root.children); // per-block element identity, captured before the toggle

  const EDIT_BLOCK = 4;
  const ps = root.querySelectorAll("p");
  expect(ps.length).toBe(BLOCK_COUNT);
  const targetP = ps[EDIT_BLOCK]!;
  const textNode = targetP.firstChild!;
  // Select a sub-range WITHIN block 4's own text run -- entirely inside one block.
  selectRangeIn(textNode, 10, 20);
  fireFormatBeforeInput("formatBold");

  expect(attributesAt(handle.getDoc(), EDIT_BLOCK * LEAF + 1 + 10).bold).toBe(true); // the toggle landed
  expect(handle.touched()).toBe(1); // THE headline number: block-level reference-skip holds
  expect(handle.removed()).toBe(0);

  expect(root.children.length).toBe(BLOCK_COUNT);
  for (let i = 0; i < BLOCK_COUNT; i++) {
    if (i === EDIT_BLOCK) continue;
    expect(root.children[i]).toBe(elsBefore[i]); // every OTHER block's element is reference-identical
  }
});
