// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid, materialize, apply, applyOp, addMark, createAllocator } from "@zettel/model";
import { project } from "@zettel/projection";
import { planEdit, intentOf, isComposition, markIntentOf } from "./input.js";
import { render } from "./render.js";
import { offsetToDomPoint, domPointToOffset } from "./selection.js";
import { rootBlocks } from "@zettel/projection";

// Fixture: two paragraph blocks, "ab" and "cd". Ids spaced by agent (base
// doc uses agent "a") so the allocator's "user" agent never collides.
//   live offsets: 0=marker(block1) 1='a' 2='b' 3=marker(block2) 4='c' 5='d'
const twoBlockDoc = () =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "cd"),
  );

// Fixture for the word-delete witnesses: a single block containing three
// space-separated words. Live offsets: 0=marker 1..11='foo bar baz'
//   f=1 o=2 o=3 ' '=4 b=5 a=6 r=7 ' '=8 b=9 a=10 z=11
const wordsDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "foo bar baz"));

test("replace over a collapsed range ([lo,hi) with lo===hi) inserts text and advances the caret", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "replace", lo: 2, hi: 2, text: "x" }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(3);
  expect(materialize(after)).toBe(" axb cd"); // marker renders as space in materialize
  // mount.ts writes the caret via offsetToDomPoint(afterDoc, afterMap, plan.caretAfter)
  // directly (no anchor round-trip -- see mount.ts's onInput comment). Confirm that
  // resolves to a real, correctly-positioned DOM point: offset 3 in the after-doc is
  // immediately after the inserted "x" (before "b"), so round-tripping through
  // domPointToOffset must yield 3 right back.
  const { map } = render(after, project(after));
  const point = offsetToDomPoint(after, map, plan!.caretAfter);
  expect(domPointToOffset(after, map, point.node, point.offset)).toBe(3);
});

test("replace over a real (non-collapsed) range deletes the span and inserts the replacement text", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // select "ab" (offsets [1,3)) and type "X"
  const plan = planEdit(d, alloc, { kind: "replace", lo: 1, hi: 3, text: "X" }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(2);
  expect(materialize(after)).toBe(" X cd");
});

test("delete over [caret-1,caret) deletes the character before the caret (collapsed-range backspace)", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // range [2,3) = 'b' (the char immediately before old caret 3, before block2's marker)
  const plan = planEdit(d, alloc, { kind: "delete", lo: 2, hi: 3 }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(2);
  expect(materialize(after)).toBe(" a cd");
});

test("delete a range crossing a block marker merges the two blocks", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // range [1,4) = 'a','b', and block2's marker -- lo inside block1, hi at block2's content start
  const plan = planEdit(d, alloc, { kind: "delete", lo: 1, hi: 4 }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(1);
  // Both the marker and block1's content are gone: one block left, containing "cd".
  expect(materialize(after)).toBe(" cd");
  const tree = project(after);
  expect(tree.children.length).toBe(1);
  expect(rootBlocks(tree)[0]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("cd");
});

test("split over a collapsed range inserts a paragraph marker at lo and advances by 1", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // caret at offset 3 = right after "ab" (before block2's marker)
  const plan = planEdit(d, alloc, { kind: "split", lo: 3, hi: 3 }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(4);
  const tree = project(after);
  expect(tree.children.length).toBe(3);
  expect(rootBlocks(tree)[0]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("ab");
  expect(rootBlocks(tree)[1]!.inline.length).toBe(0);
  expect(rootBlocks(tree)[2]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("cd");
  // Same round-trip check as the replace test above: offset 4 in the after-doc is
  // the start of the freshly-split (empty) middle block.
  const { map } = render(after, tree);
  const point = offsetToDomPoint(after, map, plan!.caretAfter);
  expect(domPointToOffset(after, map, point.node, point.offset)).toBe(4);
});

test("each delete's transaction op carries a livenessId, so apply/spliceAt never throws", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "delete", lo: 1, hi: 2 }, undefined, undefined, 0);
  const op = plan!.txn.ops[0]!;
  expect(op.op).toBe("splice");
  expect((op as { livenessId?: unknown }).livenessId).toBeDefined();
});

test("delete over an empty range (lo === hi, nothing selected) returns null", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "delete", lo: 0, hi: 0 }, undefined, undefined, 0);
  expect(plan).toBeNull();
});

test("replace with empty text and an empty range returns null (true no-op)", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "replace", lo: 1, hi: 1, text: "" }, undefined, undefined, 0);
  expect(plan).toBeNull();
});

test("replace with empty text but a non-empty range is a pure deletion", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "replace", lo: 1, hi: 3, text: "" }, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(1);
  expect(materialize(after)).toBe("  cd");
});

test("planEdit returns null for an out-of-range or inverted span rather than throwing", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  expect(planEdit(d, alloc, { kind: "replace", lo: 999, hi: 999, text: "x" }, undefined, undefined, 0)).toBeNull();
  expect(planEdit(d, alloc, { kind: "replace", lo: -1, hi: -1, text: "x" }, undefined, undefined, 0)).toBeNull();
  expect(planEdit(d, alloc, { kind: "delete", lo: 3, hi: 1 }, undefined, undefined, 0)).toBeNull(); // hi < lo
});

test("intentOf maps beforeinput inputTypes to range-based Intents, and unhandled types to null", () => {
  expect(intentOf("insertText", "x", 2, 5, "paragraph")).toEqual({ kind: "replace", lo: 2, hi: 5, text: "x" });
  expect(intentOf("insertText", null, 2, 5, "paragraph")).toBeNull();
  expect(intentOf("insertReplacementText", "y", 2, 5, "paragraph")).toEqual({ kind: "replace", lo: 2, hi: 5, text: "y" });
  expect(intentOf("deleteContentBackward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteContentForward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteWordBackward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteWordForward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteHardLineBackward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteHardLineForward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteSoftLineBackward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("deleteSoftLineForward", null, 2, 5, "paragraph")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("insertParagraph", null, 2, 5, "paragraph")).toEqual({ kind: "split", lo: 2, hi: 5 });
  expect(intentOf("historyUndo", null, 2, 5, "paragraph")).toBeNull();
});

test("isComposition recognizes composition-related inputTypes only", () => {
  expect(isComposition("insertCompositionText")).toBe(true);
  expect(isComposition("deleteCompositionText")).toBe(true);
  expect(isComposition("insertText")).toBe(false);
  expect(isComposition("deleteContentBackward")).toBe(false);
});

// ---------------------------------------------------------------------------
// Step 3: the characterization matrix.
//
// Each case is (inputType, [lo,hi)) -> the effect the resulting splice has on
// materialize (or the projected tree, for structural changes). The two
// witnesses below are the whole point of this task: they show a splice whose
// *width* comes from the DOM-reported range, not from any caret-adjacent
// inference the view could make on its own.
// ---------------------------------------------------------------------------

test("WITNESS 1: deleteWordBackward over a whole word mid-text deletes the word", () => {
  const d = wordsDoc();
  const alloc = createAllocator("user", 1000);
  expect(materialize(d)).toBe(" foo bar baz");
  // getTargetRanges() reports [5,8) -- exactly "bar" -- because the browser
  // (not this view) computed the word boundary. A collapsed caret at, say,
  // offset 8 could only ever justify a single-character delete; this range
  // is what makes a genuine multi-char, un-inferrable-from-caret deletion
  // possible.
  const lo = 5;
  const hi = 8;
  const intent = intentOf("deleteWordBackward", null, lo, hi, "paragraph");
  expect(intent).toEqual({ kind: "delete", lo: 5, hi: 8 });
  const plan = planEdit(d, alloc, intent!, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(5);
  expect(materialize(after)).toBe(" foo  baz");
});

test("WITNESS 2: deleteWordBackward at a block start, with a range crossing the block boundary, merges the two blocks", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  expect(materialize(d)).toBe(" ab cd");
  // The caret sits at block2's content start (offset 4, right after its
  // marker). getTargetRanges() for a word-backward delete there reports a
  // range reaching back INTO block1 (lo=1, block1's content start) and
  // forward to block2's content start (hi=4) -- i.e. it spans the marker.
  // A caret-only model has no way to know the delete should reach past the
  // marker into the previous block; the range says so explicitly.
  const lo = 1;
  const hi = 4;
  const intent = intentOf("deleteWordBackward", null, lo, hi, "paragraph");
  expect(intent).toEqual({ kind: "delete", lo: 1, hi: 4 });
  const plan = planEdit(d, alloc, intent!, undefined, undefined, 0);
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(1);
  // materialize joins the two blocks: block1's content and the marker are
  // both gone, leaving a single block with block2's "cd".
  expect(materialize(after)).toBe(" cd");
  const tree = project(after);
  expect(tree.children.length).toBe(1);
  expect(rootBlocks(tree)[0]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("cd");
});

test("insertText over a non-collapsed range replaces the selection", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const lo = 1;
  const hi = 3; // "ab" selected
  const intent = intentOf("insertText", "X", lo, hi, "paragraph");
  expect(intent).toEqual({ kind: "replace", lo: 1, hi: 3, text: "X" });
  const plan = planEdit(d, alloc, intent!, undefined, undefined, 0);
  const after = apply(d, plan!.txn);
  expect(materialize(after)).toBe(" X cd");
});

test("insertParagraph over a non-collapsed range deletes the selection and inserts a marker (split)", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const lo = 1;
  const hi = 3; // "ab" selected, Enter pressed
  const intent = intentOf("insertParagraph", null, lo, hi, "paragraph");
  expect(intent).toEqual({ kind: "split", lo: 1, hi: 3 });
  const plan = planEdit(d, alloc, intent!, undefined, undefined, 0);
  const after = apply(d, plan!.txn);
  const tree = project(after);
  // "ab" is gone; a new (empty) marker takes its place, then block2's
  // original marker + "cd" follows as a third block.
  expect(tree.children.length).toBe(3);
  expect(rootBlocks(tree)[0]!.inline.length).toBe(0);
  expect(rootBlocks(tree)[1]!.inline.length).toBe(0);
  expect(rootBlocks(tree)[2]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("cd");
});

test("unknown inputType (formatBold) -> intentOf returns null regardless of range", () => {
  expect(intentOf("formatBold", null, 1, 3, "paragraph")).toBeNull();
  expect(intentOf("formatBold", null, 2, 2, "paragraph")).toBeNull();
});

// M2.5 Task 3 — `code` joins bold/italic as a toggleable inline mark. The gate that went
// red for this unit was the TYPECHECK, not vitest: `markIntentOf` is type-agnostic at
// runtime, so what was missing was the `Intent` union's willingness to name `code` at all.
// These pin the toggle semantics the input rules (Task 8) will lean on.
test("markIntentOf plans an ADD for an unmarked range under the code mark", () => {
  const d = twoBlockDoc();
  expect(markIntentOf(d, "code", 1, 3)).toEqual({ kind: "mark", markType: "code", action: "add", lo: 1, hi: 3 });
});

test("markIntentOf plans a REMOVE once the range is fully code-marked", () => {
  let d = twoBlockDoc();
  d = applyOp(d, addMark(d, 1, 3, "code", pid("m", 0), true));
  expect(markIntentOf(d, "code", 1, 3)).toEqual({ kind: "mark", markType: "code", action: "remove", lo: 1, hi: 3 });
});

test("markIntentOf still bails on a collapsed range for code, as it does for bold", () => {
  const d = twoBlockDoc();
  expect(markIntentOf(d, "code", 2, 2)).toBeNull();
});

// --- M2.5 Task 9: Enter means different things in different blocks ---

test("insertParagraph inside a code block inserts a newline instead of splitting", () => {
  // Shape A (Task 0): a fence is ONE block holding its own newlines, so Enter
  // inside it must add a line to that block, not manufacture a second block.
  expect(intentOf("insertParagraph", null, 5, 5, "code")).toEqual({ kind: "replace", lo: 5, hi: 5, text: "\n" });
});

test("insertParagraph in a paragraph still splits", () => {
  expect(intentOf("insertParagraph", null, 5, 5, "paragraph")).toEqual({ kind: "split", lo: 5, hi: 5 });
});

test("insertParagraph over a SELECTION inside a fence replaces it with a newline", () => {
  expect(intentOf("insertParagraph", null, 5, 9, "code")).toEqual({ kind: "replace", lo: 5, hi: 9, text: "\n" });
});

test("insertLineBreak is supported inside a code block and still bails elsewhere", () => {
  // Shift+Enter. Unsupported everywhere before this — inside a fence it is the
  // same edit as Enter, and refusing it there would be a refusal with no reason.
  expect(intentOf("insertLineBreak", null, 5, 5, "code")).toEqual({ kind: "replace", lo: 5, hi: 5, text: "\n" });
  expect(intentOf("insertLineBreak", null, 5, 5, "paragraph")).toBeNull();
  expect(intentOf("insertLineBreak", null, 5, 5, "list-item")).toBeNull();
});

test("the block type does not leak into unrelated inputTypes", () => {
  expect(intentOf("insertText", "x", 2, 5, "code")).toEqual({ kind: "replace", lo: 2, hi: 5, text: "x" });
  expect(intentOf("deleteContentBackward", null, 2, 5, "code")).toEqual({ kind: "delete", lo: 2, hi: 5 });
  expect(intentOf("historyUndo", null, 2, 5, "code")).toBeNull();
});
