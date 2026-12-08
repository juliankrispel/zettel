// @vitest-environment jsdom
// `setBlockAttr` checks the attribute against `def`, not against the block's own type.
import { afterEach, beforeEach, expect, test } from "vitest";
import { combine, createEditor, defineBlock, retype, setBlockAttr, type Command, type Editor } from "./index.js";
import { doc, marker, outline, pid, text } from "./testing.js";

const callout = defineBlock("callout", { attrs: { tone: ["info", "warn"] } });
const id = pid("t", 0);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const start = (): Editor => {
  editor = createEditor({ definitions: [callout], doc: doc(marker(id, "text"), text(pid("t", 1), "hi")) }).mount(el);
  editor.select({ anchor: { block: id, offset: 0 } });
  return editor;
};

const toneWarn: Command = (state) => state.selection.kind === "cursor" ? setBlockAttr(state, state.selection.block, callout, "tone", "warn") : null;
const toCallout: Command = (state) => state.selection.kind === "cursor" ? retype(state, state.selection.block, callout) : null;

test("on a block of another type, setBlockAttr stores the attribute, which shows once the block is a def", () => {
  const e = start();
  expect(e.run(toneWarn)).toBe(true);
  expect(outline(e)).toBe('text "hi"');
  e.run(toCallout);
  expect(outline(e)).toBe('callout[tone=warn] "hi"');
});

test("setBlockAttr and retype made from one state, applied together, give a def with the attribute", () => {
  const e = start();
  expect(e.run((state) => combine(toCallout(state), toneWarn(state)))).toBe(true);
  expect(outline(e)).toBe('callout[tone=warn] "hi"');
});
