// @vitest-environment jsdom
// Where `retype` leaves the caret: where it was, in the same block.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineBlock, retype, type Command, type Editor } from "./index.js";
import { doc, marker, outline, pid, text } from "./testing.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

test("retype keeps the caret where it was, in the same block", () => {
  const heading = defineBlock("heading");
  const id = pid("t", 10);
  editor = createEditor({ definitions: [heading], doc: doc(marker(pid("t", 0), "text"), text(pid("t", 1), "ab"), marker(id, "text"), text(pid("t", 11), "cdef")) }).mount(el);
  editor.select({ anchor: { block: id, offset: 2 } });
  const toHeading: Command = (state) => state.selection.kind === "cursor" ? retype(state, state.selection.block, heading) : null;
  expect(editor.run(toHeading)).toBe(true);
  expect(outline(editor)).toBe('text "ab"\nheading "cdef"');
  const s = editor.state?.selection;
  expect(s?.kind === "cursor" ? [s.block.id, s.block.type, s.offset] : s).toEqual([id, "heading", 2]);
});
