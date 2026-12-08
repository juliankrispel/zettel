// @vitest-environment jsdom
// `retype` does not check nesting: a list item retyped leaves its list behind. The kit's
// `setBlockType` takes the item out of its list.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, retype, type Command, type Editor } from "@zettel/editor";
import { doc, marker, outline, pid, text } from "@zettel/editor/testing";
import { blocks, kit, setBlockType } from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const item = pid("i", 0);
const run = (command: Command): string => {
  editor = createEditor({ ...kit, doc: doc(marker(pid("l", 0), "list"), marker(item, "list-item", {}, pid("l", 0)), text(pid("i", 1), "item")) }).mount(el);
  editor.select({ anchor: { block: item, offset: 0 } });
  expect(editor.run(command)).toBe(true);
  return outline(editor);
};

test("retype turns a list item into a heading and leaves the list, now empty, behind", () => {
  expect(run((state) => state.selection.kind === "cursor" ? retype(state, state.selection.block, blocks.heading) : null)).toBe('list\nheading "item"');
});

test("setBlockType takes the list item out of its list", () => {
  expect(run(setBlockType(blocks.heading))).toBe('heading "item"');
});
