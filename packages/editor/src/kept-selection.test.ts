// @vitest-environment jsdom
// An edit that names no selection keeps the selection by block and offset while its blocks are
// live, and as document offsets when one of them is gone.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineBlock, insertBlock, removeBlock, type Command, type Editor } from "./index.js";
import { doc, marker, outline, pid, text } from "./testing.js";

const para = defineBlock("para");
const one = pid("a", 0), two = pid("b", 0);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const start = (): Editor => {
  editor = createEditor({ definitions: [para], doc: doc(marker(one, "para"), text(pid("a", 1), "abc"), marker(two, "para"), text(pid("b", 1), "def")) }).mount(el);
  return editor;
};
const where = (e: Editor) => {
  const s = e.state?.selection;
  const at = (p: { readonly block: { readonly id: { readonly peer: string } }; readonly offset: number }) => `${p.block.id.peer}:${p.offset}`;
  return s?.kind === "cursor" ? at(s) : s?.kind === "range" ? `${at(s.anchor)}-${at(s.focus)}` : s?.kind;
};

test("a range across two blocks keeps both ends when a block is inserted before them", () => {
  const e = start();
  e.select({ anchor: { block: one, offset: 1 }, focus: { block: two, offset: 2 } });
  const before: Command = (state) => {
    const made = insertBlock(state, state.block(one)!, para, { text: "new" });
    return made && { ops: made.ops };
  };
  expect(e.run(before)).toBe(true);
  expect(outline(e)).toBe('para "new"\npara "abc"\npara "def"');
  expect(where(e)).toBe("a:1-b:2");
});

test("when the edit removes the caret's block, the caret stays beside the same characters", () => {
  const e = start();
  e.select({ anchor: { block: two, offset: 1 } });
  expect(e.run((state) => removeBlock(state, state.block(two)!))).toBe(true);
  expect(outline(e)).toBe('para "abcdef"');
  // "d|ef" is now "abcd|ef". (By document offset it was "abcde|f": one marker fewer before it.)
  expect(where(e)).toBe("a:4");
});
