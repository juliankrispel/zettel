// @vitest-environment jsdom
// Enter means a LINE inside a fence, and only the empty last line
// means "let me out". A fence is one block holding its own
// newlines, so a split here would cut one code block into two.
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { attributesAt, createSchema, defineBlock, doc, marker, text, pid, materialize, materializeRange, type BlockDef, type Doc, type Schema } from "@zettel/model";
import { builtinIslandsForTest, figureIsland, kitDefinitions, testSchema } from "@zettel/test-islands";
import { kit } from "@zettel/kit";
import type { ChildNode } from "@zettel/projection";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const fenceDoc = (body: string, trailing?: string) => {
  const runs = [marker(pid("a", 0), "code"), text(pid("a", 1), body)];
  // A sibling AFTER the fence, because a fence at the very end of the document
  // is the one case where getting the exit wrong still looks right.
  if (trailing !== undefined) {
    runs.push(marker(pid("a", 500), "paragraph"), text(pid("a", 501), trailing));
  }
  return doc(...runs);
};

const caretAt = (modelOffset: number): void => {
  let seen = 0;
  for (const block of Array.from(root.children)) {
    seen += 1; // the block's own marker
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      const t = n as unknown as Text;
      if (modelOffset <= seen + t.data.length) {
        const r = document.createRange();
        r.setStart(t, modelOffset - seen);
        r.collapse(true);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
      seen += t.data.length;
      n = walker.nextNode();
    }
  }
  throw new Error(`no DOM point for offset ${modelOffset}`);
};

const press = (inputType: "insertParagraph" | "insertLineBreak"): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true }));
};

test("Enter inside a fence adds a line to THAT block, it does not split it in two", () => {
  handle = mount(root, fenceDoc("ab", "after"), { peer: "v" });
  caretAt(2); // between "a" and "b"
  press("insertParagraph");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
  // Still ONE code block — the whole point of shape A.
  const tree = project(handle.getDoc());
  expect(tree.children.filter((b) => b.blockType === "code")).toHaveLength(1);
  expect(root.querySelectorAll("pre")).toHaveLength(1);
});

test("Shift+Enter inside a fence does the same thing", () => {
  handle = mount(root, fenceDoc("ab", "after"), { peer: "v" });
  caretAt(2);
  press("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
});

test("Enter at the end of a fence whose last line has CONTENT just adds a line", () => {
  handle = mount(root, fenceDoc("ab", "after"), { peer: "v" });
  caretAt(3); // after "b"
  press("insertParagraph");
  expect(materialize(handle.getDoc())).toBe(" ab\n after");
  expect(project(handle.getDoc()).children.filter((b) => b.blockType === "code")).toHaveLength(1);
});

test("Enter on the EMPTY last line of a fence leaves the fence", () => {
  // "a\n" with the caret at the very end: the author is standing on an empty
  // last line, which is the one gesture that means "let me out".
  handle = mount(root, fenceDoc("a\n", "after"), { peer: "v" });
  caretAt(3); // after the "\n"
  press("insertParagraph");
  const d = handle.getDoc();
  // The empty line is GONE and a new paragraph stands after the fence.
  expect(materialize(d)).toBe(" a  after");
  const tree = project(d);
  expect(tree.children.map((b) => b.blockType)).toEqual(["code", "paragraph", "paragraph"]);
  expect(root.querySelectorAll("pre")).toHaveLength(1);
  expect(root.querySelector("pre")!.textContent).toBe("a");
});

test("the exit puts the caret in the new paragraph, not back in the fence", () => {
  handle = mount(root, fenceDoc("a\n", "after"), { peer: "v" });
  caretAt(3);
  press("insertParagraph");
  const sel = handle.selectionOffsets()!;
  expect(sel.from).toBe(sel.to);
  expect(sel.from).toBe(3); // [0]=code marker, [1]="a", [2]=new paragraph marker, content at 3
});

test("a fence at the very END of the document exits the same way", () => {
  handle = mount(root, fenceDoc("a\n"), { peer: "v" });
  caretAt(3);
  press("insertParagraph");
  expect(project(handle.getDoc()).children.map((b) => b.blockType)).toEqual(["code", "paragraph"]);
});

test("Enter in a PARAGRAPH still splits — the fence rule did not leak", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")), { peer: "v" });
  caretAt(2);
  press("insertParagraph");
  expect(project(handle.getDoc()).children.map((b) => b.blockType)).toEqual(["paragraph", "paragraph"]);
});

// ── Each Enter and Shift+Enter in a fence, with the caret after it and what one undo restores ──

// The blocks of `d` as drawn, nested: a type, then its children's.
const shape = (d: Doc): unknown[] => {
  const walk = (nodes: readonly ChildNode[]): unknown[] => nodes.map((n) => n.children.length === 0 ? n.blockType : [n.blockType, walk(n.children)]);
  return walk(project(d).children);
};
const fire = (inputType: string, init: Partial<InputEventInit> = {}): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true, ...init });
  root.dispatchEvent(e);
  return e;
};
// Sets the selection, fires `inputType`, then undoes: the document, shape and caret after the
// gesture, and the document and selection after the undo.
const gesture = (d: Doc, lo: number, hi: number, inputType: string) => {
  handle = mount(root, d, { peer: "v" });
  probe(handle).debugWriteSelection({ lo, hi });
  fire(inputType);
  const after = [materialize(handle.getDoc()), shape(handle.getDoc()), handle.selectionOffsets()];
  handle.undo();
  return [...after, materialize(handle.getDoc()), handle.selectionOffsets()];
};

test("Enter mid-line in a fence: a newline, the caret after it; undo restores both", () => {
  expect(gesture(fenceDoc("ab", "after"), 2, 2, "insertParagraph")).toEqual([" a\nb after", ["code", "paragraph"], { from: 3, to: 3 }, " ab after", { from: 2, to: 2 }]);
});

test("Enter at the end of a fence: a newline, the caret after it; undo restores both", () => {
  expect(gesture(fenceDoc("ab", "after"), 3, 3, "insertParagraph")).toEqual([" ab\n after", ["code", "paragraph"], { from: 4, to: 4 }, " ab after", { from: 3, to: 3 }]);
});

test("Enter on a fence's empty last line: the newline goes, a paragraph after it; undo restores both", () => {
  expect(gesture(fenceDoc("a\n", "after"), 3, 3, "insertParagraph")).toEqual([" a  after", ["code", "paragraph", "paragraph"], { from: 3, to: 3 }, " a\n after", { from: 3, to: 3 }]);
});

test("Enter over a range in a fence: the range becomes a newline; undo restores the range", () => {
  expect(gesture(fenceDoc("abcd", "after"), 2, 4, "insertParagraph")).toEqual([" a\nd after", ["code", "paragraph"], { from: 3, to: 3 }, " abcd after", { from: 2, to: 4 }]);
});

test("Shift+Enter in a fence: a newline; undo restores it", () => {
  expect(gesture(fenceDoc("ab", "after"), 2, 2, "insertLineBreak")).toEqual([" a\nb after", ["code", "paragraph"], { from: 3, to: 3 }, " ab after", { from: 2, to: 2 }]);
});

test("Shift+Enter over a range in a fence: the range becomes a newline", () => {
  expect(gesture(fenceDoc("abcd", "after"), 2, 4, "insertLineBreak").slice(0, 3)).toEqual([" a\nd after", ["code", "paragraph"], { from: 3, to: 3 }]);
});

// details "S" holding code "a\n": details 0, S 1, code 2, a 3, \n 4, caret on the empty line 5.
const D = pid("d", 0), C = pid("c", 0);
const fenceIn = (container: "details" | "list-item"): Doc => container === "details"
  ? doc(marker(D, "details"), text(pid("d", 1), "S"), marker(C, "code", {}, D), text(pid("c", 1), "a\n"))
  : doc(marker(pid("l", 0), "list"), marker(D, "list-item", {}, pid("l", 0)), text(pid("d", 1), "S"), marker(C, "code", {}, D), text(pid("c", 1), "a\n"));

test("Enter on the empty last line of a fence inside a details: a paragraph after it, inside the details", () => {
  expect(gesture(fenceIn("details"), 5, 5, "insertParagraph")).toEqual([" S a ", [["details", ["code", "paragraph"]]], { from: 5, to: 5 }, " S a\n", { from: 5, to: 5 }]);
});

test("Enter on the empty last line of a fence inside a list item: a paragraph after it, inside the item", () => {
  expect(gesture(fenceIn("list-item"), 6, 6, "insertParagraph")).toEqual(["  S a ", [["list", [["list-item", ["code", "paragraph"]]]]], { from: 6, to: 6 }, "  S a\n", { from: 6, to: 6 }]);
});

test("typing, Enter and typing again in a fence are one undo step: the newline joins the typing", () => {
  handle = mount(root, fenceDoc("x", "after"), { peer: "v" });
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 });
  fire("insertText", { data: "a" });
  fire("insertParagraph");
  fire("insertText", { data: "b" });
  expect(materialize(handle.getDoc())).toBe(" xa\nb after");
  const steps: string[] = [];
  for (let i = 0; i < 3; i++) { handle.undo(); steps.push(materialize(handle.getDoc())); }
  expect(steps).toEqual([" x after", " x after", " x after"]);
});

test("a bold toggle at a caret in a fence holds over Enter: the newline and the text typed after it are bold", async () => {
  handle = mount(root, fenceDoc("x", "after"), { peer: "v" });
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 });
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true, bubbles: true }));
  await Promise.resolve();
  fire("insertParagraph");
  fire("insertText", { data: "b" });
  const d = handle.getDoc();
  expect([materialize(d), attributesAt(d, 2)["bold"], attributesAt(d, 3)["bold"]]).toEqual([" x\nb after", true, true]);
});

test("Shift+Enter as a keydown and then its beforeinput adds one newline", () => {
  handle = mount(root, fenceDoc("ab", "after"), { peer: "v" });
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 });
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, cancelable: true, bubbles: true }));
  fire("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
});

test("a plain Enter the engine reports as insertLineBreak adds a newline in a fence", () => {
  handle = mount(root, fenceDoc("ab", "after"), { peer: "v" });
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 });
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
  fire("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
});

test("Enter and Shift+Enter in a fence during a composition add a newline; on the empty last line Enter leaves", () => {
  const during = (d: Doc, at: number, inputType: string): unknown[] => {
    handle?.destroy();
    handle = mount(root, d, { peer: "v" });
    probe(handle).debugWriteSelection({ lo: at, hi: at });
    const e = fire(inputType, { isComposing: true });
    return [materialize(handle.getDoc()), shape(handle.getDoc()), e.defaultPrevented];
  };
  expect(during(fenceDoc("ab", "after"), 2, "insertParagraph")).toEqual([" a\nb after", ["code", "paragraph"], true]);
  expect(during(fenceDoc("a\n", "after"), 3, "insertParagraph")).toEqual([" a  after", ["code", "paragraph", "paragraph"], true]);
  expect(during(fenceDoc("ab", "after"), 2, "insertLineBreak")).toEqual([" a\nb after", ["code", "paragraph"], true]);
});

// ── What Enter means comes from the block's definition (`multiline`), not from its name ──

const withBlock = (block: BlockDef): Schema => createSchema({
  name: "host", version: 1, textBlock: "paragraph",
  use: [...kitDefinitions.filter((d) => !(d.kind === "block" && d.name === block.name)), block],
});
// Each gesture on a fresh surface over `schema`: the document, the blocks as drawn, the caret,
// whether it was prevented, and the document after one undo.
const on = (schema: Schema, type: string, body: string, lo: number, inputType: string): unknown[] => {
  handle?.destroy();
  handle = mount(root, doc(marker(pid("a", 0), type), text(pid("a", 1), body), marker(pid("a", 500), "paragraph"), text(pid("a", 501), "after")), { peer: "v", schema });
  probe(handle).debugWriteSelection({ lo, hi: lo });
  const e = fire(inputType);
  const d = handle.getDoc();
  const out = [materialize(d), project(d, undefined, { schema }).children.map((b) => b.blockType), handle.selectionOffsets(), e.defaultPrevented];
  handle.undo();
  return [...out, materialize(handle.getDoc())];
};

test("a host block declared multiline takes Enter and Shift+Enter as a line, and leaves on its empty last line", () => {
  const verse = withBlock(defineBlock("verse", { multiline: true }));
  expect([
    on(verse, "verse", "ab", 2, "insertParagraph"),
    on(verse, "verse", "ab", 2, "insertLineBreak"),
    on(verse, "verse", "a\n", 3, "insertParagraph"),
  ]).toEqual([
    [" a\nb after", ["verse", "paragraph"], { from: 3, to: 3 }, true, " ab after"],
    [" a\nb after", ["verse", "paragraph"], { from: 3, to: 3 }, true, " ab after"],
    [" a  after", ["verse", "paragraph", "paragraph"], { from: 3, to: 3 }, true, " a\n after"],
  ]);
});

test("a block named code that is not declared multiline splits on Enter, as a heading does, and refuses Shift+Enter", () => {
  const plain = withBlock(defineBlock("code", { attrs: { lang: "string" } }));
  expect([on(plain, "code", "ab", 2, "insertParagraph"), on(plain, "code", "ab", 2, "insertLineBreak")]).toEqual([
    [" a b after", ["code", "paragraph", "paragraph"], { from: 3, to: 3 }, true, " ab after"],
    [" ab after", ["code", "paragraph"], { from: 2, to: 2 }, true, " ab after"],
  ]);
});

test("Enter after a fence's line break with a figure after the caret adds a line: the caret is not at the end of the fence", () => {
  // code 0, "ab\n" 1..3, figure 4, paragraph 5: the caret after the "\n" is 4. The figure shares the
  // fence's line here, so the typed line break takes it onto a line of its own (island-own-line.test.ts).
  const d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "ab\n"), figureIsland(pid("f", 0), doc(marker(pid("m", 0), "paragraph")), doc(marker(pid("c", 0), "paragraph"))), marker(pid("a", 500), "paragraph"), text(pid("a", 501), "after"));
  handle = mount(root, d, { peer: "v", schema: testSchema, views: [...kit.views, ...builtinIslandsForTest] });
  probe(handle).debugWriteSelection({ lo: 4, hi: 4 });
  fire("insertParagraph");
  const after = handle.getDoc();
  expect([materializeRange(after, 1, 5), project(after, undefined, { schema: testSchema }).children.map((b) => b.blockType), handle.selectionOffsets()])
    .toEqual(["ab\n\n", ["code", "paragraph", "paragraph"], { from: 5, to: 5 }]);
});

test("Shift+Enter on the empty last line of a fence leaves it, alone or as a keydown then its beforeinput, once", () => {
  expect(gesture(fenceDoc("a\n", "after"), 3, 3, "insertLineBreak")).toEqual([" a  after", ["code", "paragraph", "paragraph"], { from: 3, to: 3 }, " a\n after", { from: 3, to: 3 }]);
  handle?.destroy();
  handle = mount(root, fenceDoc("a\n", "after"), { peer: "v" });
  probe(handle).debugWriteSelection({ lo: 3, hi: 3 });
  const down = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(down);
  const e = fire("insertLineBreak");
  expect([materialize(handle.getDoc()), shape(handle.getDoc()), down.defaultPrevented, e.defaultPrevented]).toEqual([" a  after", ["code", "paragraph", "paragraph"], true, true]);
});

// Core knows no "empty last line": leaving a block declared multiline is a command's (the kit's
// leaveMultiline). With no keys, Enter there is a newline like any other in the block.
test("with no keys, Enter on the empty last line of a fence adds a newline and the fence stays one block", () => {
  handle = mount(root, fenceDoc("a\n", "after"), { peer: "v", keys: [] });
  probe(handle).debugWriteSelection({ lo: 3, hi: 3 });
  const e = fire("insertParagraph");
  expect([materialize(handle.getDoc()), shape(handle.getDoc()), handle.selectionOffsets(), e.defaultPrevented])
    .toEqual([" a\n\n after", ["code", "paragraph"], { from: 4, to: 4 }, true]);
});

test("Shift+Enter in a paragraph is still refused, as it always was", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")), { peer: "v" });
  caretAt(2);
  const before = materialize(handle.getDoc());
  press("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(before);
});
