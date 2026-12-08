// @vitest-environment jsdom
// `combine`: edits made from one state, applied together as one undo step.
import { afterEach, beforeEach, expect, test } from "vitest";
import { combine, createEditor, defineBlock, deleteText, insertText, retype, type Command, type Edit, type Editor } from "./index.js";
import { doc, marker, outline, pid, text } from "./testing.js";

const heading = defineBlock("heading");
const id = pid("t", 0);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const start = (): Editor => {
  editor = createEditor({ definitions: [heading], doc: doc(marker(id, "text"), text(pid("t", 1), "# Title")) }).mount(el);
  editor.select({ anchor: { block: id, offset: 2 } });
  return editor;
};

test("combine applies edits made from one state as one undo step", () => {
  const e = start();
  const toHeading: Command = (state) => state.selection.kind === "cursor"
    ? combine(deleteText(state, state.selection.block, 0, 2), retype(state, state.selection.block, heading))
    : null;
  expect(e.run(toHeading)).toBe(true);
  expect(outline(e)).toBe('heading "Title"');
  e.undo();
  expect(outline(e)).toBe('text "# Title"');
});

test("combine is null when any edit is null, and takes the selection of the last edit that names one", () => {
  const at = (offset: number): Edit => ({ ops: [], selection: { anchor: { block: id, offset } } });
  expect(combine({ ops: [] }, null)).toBeNull();
  expect(combine(at(1), at(3), { ops: [] })?.selection).toEqual({ anchor: { block: id, offset: 3 } });
  expect(combine({ ops: [] }, {})).toEqual({ ops: [] });
});

test("combine takes the marks armed by the last edit that arms them", () => {
  const bold = new Set(["bold"]), none = new Set<string>();
  expect(combine({ nextMarks: bold }, { ops: [] })).toEqual({ ops: [], nextMarks: bold });
  expect(combine({ nextMarks: bold }, { nextMarks: none })?.nextMarks).toBe(none);
});

test("combine keeps each edit's ops in order", () => {
  const e = start();
  const twice: Command = (state) => state.selection.kind === "cursor"
    ? combine(insertText(state, state.selection.block, 7, "!"), insertText(state, state.selection.block, 0, ">"))
    : null;
  e.run(twice);
  expect(outline(e)).toBe('text "># Title!"');
});
