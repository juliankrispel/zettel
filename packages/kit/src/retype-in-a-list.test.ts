// @vitest-environment jsdom
// `retype` does not check nesting: a list item retyped to a heading is drawn after its list, below
// the items that followed it. The kit's `setBlockType` takes the item out of its list.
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

test("retype on the middle of three items draws it after the list, which keeps the other two", () => {
  const list = pid("l", 0), a = pid("a", 0), b = pid("b", 0), c = pid("c", 0);
  editor = createEditor({ ...kit, doc: doc(
    marker(list, "list"),
    marker(a, "list-item", {}, list), text(pid("a", 1), "a"),
    marker(b, "list-item", {}, list), text(pid("b", 1), "b"),
    marker(c, "list-item", {}, list), text(pid("c", 1), "c"),
  ) }).mount(el);
  editor.select({ anchor: { block: b, offset: 0 } });
  expect(editor.run((state) => state.selection.kind === "cursor" ? retype(state, state.selection.block, blocks.heading) : null)).toBe(true);
  expect(outline(editor)).toBe('list\n  list-item "a"\n  list-item "c"\nheading "b"');
});

test("setBlockType takes the list item out of its list", () => {
  expect(run(setBlockType(blocks.heading))).toBe('heading "item"');
});
