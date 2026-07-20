// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid, materialize, apply, createAllocator } from "@zettel/model";
import { project } from "@zettel/projection";
import { planEdit, intentOf, isComposition } from "./input.js";
import { render } from "./render.js";
import { offsetToDomPoint, domPointToOffset } from "./selection.js";

// Fixture: two paragraph blocks, "ab" and "cd". Ids spaced by agent (base
// doc uses agent "a") so the allocator's "user" agent never collides.
//   live offsets: 0=marker(block1) 1='a' 2='b' 3=marker(block2) 4='c' 5='d'
const twoBlockDoc = () =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "cd"),
  );

test("insertText 'x' at caret inserts a text run and advances the caret by 1", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "insertText", text: "x", caret: 2 });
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

test("backspace at caret > block start deletes the character before the caret", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // caret at offset 3 = right after "ab" (before block2's marker); backspace deletes 'b' at offset 2
  const plan = planEdit(d, alloc, { kind: "deleteBackward", caret: 3 });
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(2);
  expect(materialize(after)).toBe(" a cd");
});

test("backspace at a block start deletes the block's marker, merging the two blocks", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // caret at offset 4 = block2's content start (right after its marker, which lives at offset 3)
  const plan = planEdit(d, alloc, { kind: "deleteBackward", caret: 4 });
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(3);
  // The marker is gone: only one block remains, containing "ab" then "cd" merged.
  expect(materialize(after)).toBe(" abcd");
  const tree = project(after);
  expect(tree.children.length).toBe(1);
  expect(tree.children[0]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("abcd");
});

test("forward-delete removes the character at the caret", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "deleteForward", caret: 1 });
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(1);
  expect(materialize(after)).toBe(" b cd");
});

test("Enter (split) inserts a paragraph marker at the caret and advances by 1", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  // caret at offset 3 = right after "ab" (before block2's marker)
  const plan = planEdit(d, alloc, { kind: "split", caret: 3 });
  expect(plan).not.toBeNull();
  const after = apply(d, plan!.txn);
  expect(plan!.caretAfter).toBe(4);
  const tree = project(after);
  expect(tree.children.length).toBe(3);
  expect(tree.children[0]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("ab");
  expect(tree.children[1]!.inline.length).toBe(0);
  expect(tree.children[2]!.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("cd");
  // Same round-trip check as the insertText test above: offset 4 in the after-doc is
  // the start of the freshly-split (empty) middle block.
  const { map } = render(after, tree);
  const point = offsetToDomPoint(after, map, plan!.caretAfter);
  expect(domPointToOffset(after, map, point.node, point.offset)).toBe(4);
});

test("each delete's transaction op carries a livenessId, so apply/spliceAt never throws", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "deleteBackward", caret: 2 });
  const op = plan!.txn.ops[0]!;
  expect(op.op).toBe("splice");
  expect((op as { livenessId?: unknown }).livenessId).toBeDefined();
});

test("backspace at offset 0 (nothing before the caret) returns null", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "deleteBackward", caret: 0 });
  expect(plan).toBeNull();
});

test("insertText with empty string returns null", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  const plan = planEdit(d, alloc, { kind: "insertText", text: "", caret: 1 });
  expect(plan).toBeNull();
});

test("intentOf maps beforeinput inputTypes to Intents, and unhandled types to null", () => {
  expect(intentOf("insertText", "x", 5)).toEqual({ kind: "insertText", text: "x", caret: 5 });
  expect(intentOf("insertText", null, 5)).toBeNull();
  expect(intentOf("deleteContentBackward", null, 5)).toEqual({ kind: "deleteBackward", caret: 5 });
  expect(intentOf("deleteContentForward", null, 5)).toEqual({ kind: "deleteForward", caret: 5 });
  expect(intentOf("insertParagraph", null, 5)).toEqual({ kind: "split", caret: 5 });
  expect(intentOf("historyUndo", null, 5)).toBeNull();
});

test("isComposition recognizes composition-related inputTypes only", () => {
  expect(isComposition("insertCompositionText")).toBe(true);
  expect(isComposition("deleteCompositionText")).toBe(true);
  expect(isComposition("insertText")).toBe(false);
  expect(isComposition("deleteContentBackward")).toBe(false);
});

test("planEdit returns null for an out-of-range caret rather than throwing", () => {
  const d = twoBlockDoc();
  const alloc = createAllocator("user", 1000);
  expect(planEdit(d, alloc, { kind: "insertText", text: "x", caret: 999 })).toBeNull();
  expect(planEdit(d, alloc, { kind: "insertText", text: "x", caret: -1 })).toBeNull();
});

