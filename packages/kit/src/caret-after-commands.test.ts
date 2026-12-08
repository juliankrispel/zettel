// @vitest-environment jsdom
// Where the caret is after the kit's structural commands, built from edits joined with `combine`.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, type Command, type Editor } from "@zettel/editor";
import { doc, marker, pid, text } from "@zettel/editor/testing";
import { blocks, intoList, kit, outdentListItem, setBlockType, toggleList, toggleTodoList, wrapInDetails } from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const id = pid("p", 0);
// The caret's block id, type and offset after `commands` run on a paragraph "abc" with the caret after "a".
const caretAfter = (...commands: Command[]) => {
  editor = createEditor({ ...kit, doc: doc(marker(id, "paragraph"), text(pid("p", 1), "abc")) }).mount(el);
  editor.select({ anchor: { block: id, offset: 1 } });
  for (const c of commands) expect(editor.run(c)).toBe(true);
  const s = editor.state?.selection;
  return s?.kind === "cursor" ? [`${s.block.id.peer}:${s.block.id.counter}`, s.block.type, s.offset] : s?.kind;
};

test("the caret stays in its block after the kit's structural commands", () => {
  expect(caretAfter(toggleList)).toEqual(["p:0", "list-item", 1]);
  expect(caretAfter(toggleList, toggleList)).toEqual(["p:0", "paragraph", 1]);
  expect(caretAfter(toggleTodoList)).toEqual(["p:0", "list-item", 1]);
  expect(caretAfter(setBlockType(blocks.heading))).toEqual(["p:0", "heading", 1]);
  expect(caretAfter(wrapInDetails)).toEqual(["p:0", "paragraph", 1]);
  expect(caretAfter(toggleList, outdentListItem)).toEqual(["p:0", "paragraph", 1]);
});

test("a host command built on intoList leaves the caret at its offset in its block", () => {
  expect(caretAfter((state) => state.selection.kind === "cursor" ? intoList(state, state.selection.block, "bullet") : null)).toEqual(["p:0", "list-item", 1]);
});

test("intoList names no selection", () => {
  editor = createEditor({ ...kit, doc: doc(marker(id, "paragraph"), text(pid("p", 1), "abc")) }).mount(el);
  editor.select({ anchor: { block: id, offset: 1 } });
  const state = editor.state!, block = state.block(id)!;
  const edit = intoList(state, block, "bullet");
  expect(edit?.ops?.length).toBeGreaterThan(0);
  expect(edit?.selection).toBeUndefined();
});
