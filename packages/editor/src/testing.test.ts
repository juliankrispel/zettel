// @vitest-environment jsdom
// `@zettel/editor/testing`: `press` sends a key the way a browser does, and what the builders'
// arguments mean.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineBlock, defineMark, keymap, project, stay, type Command, type Editor, type Keymap } from "./index.js";
import { doc, marker, outline, pid, press, text } from "./testing.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

// Two plain text blocks, "ab" and "cd".
const twoBlocks = () => doc(marker(pid("t", 0), "text"), text(pid("t", 1), "ab"), marker(pid("t", 10), "text"), text(pid("t", 11), "cd"));

const start = (keys: readonly Keymap[] = []): Editor => {
  editor = createEditor({ doc: twoBlocks(), keys }).mount(el);
  return editor;
};

// The id of the n-th top-level block, as the README shows.
const blockId = (e: Editor, n: number) => {
  const b = project(e.doc, undefined, { schema: e.schema }).children[n];
  if (b?.kind !== "block") throw new Error(`no block ${n}`);
  return b.id;
};

test("Enter splits the block at the caret", async () => {
  const e = start();
  e.select({ anchor: { block: blockId(e, 0), offset: 1 } });
  await press(el, "Enter");
  expect(outline(e)).toBe('text "a"\ntext "b"\ntext "cd"');
});

test("Backspace at the start of a block joins it onto the block before", async () => {
  const e = start();
  e.select({ anchor: { block: blockId(e, 1), offset: 0 } });
  await press(el, "Backspace");
  expect(outline(e)).toBe('text "abcd"');
});

test("Mod-b runs the command bound to it", async () => {
  let runs = 0;
  const count: Command = () => { runs++; return {}; };
  const e = start([keymap({ "Mod-b": [count] })]);
  e.select({ anchor: { block: blockId(e, 0), offset: 1 } });
  await press(el, "Mod-b");
  expect(runs).toBe(1);
  // Cmd reads as Mod too, on any platform: `press` sends Ctrl, and either names the binding.
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true, cancelable: true }));
  expect(runs).toBe(2);
});

test("with Shift held, a letter is sent as a capital, as a browser sends it, and still runs its binding", async () => {
  let runs = 0;
  const count: Command = () => { runs++; return {}; };
  const e = start([keymap({ "Mod-Shift-h": [count] })]);
  e.select({ anchor: { block: blockId(e, 0), offset: 1 } });
  const keys: string[] = [];
  el.addEventListener("keydown", (ev) => keys.push(ev.key));
  await press(el, "Mod-Shift-h");
  await press(el, "Mod-h");
  await press(el, "Shift-Enter");
  expect(keys).toEqual(["H", "h", "Enter"]);
  expect(runs).toBe(1);
});

test("a keydown the keymap claims sends no beforeinput", async () => {
  const e = start([keymap({ Backspace: [stay] })]);
  e.select({ anchor: { block: blockId(e, 1), offset: 0 } });
  const inputs: string[] = [];
  el.addEventListener("beforeinput", (ev) => inputs.push((ev as InputEvent).inputType));
  await press(el, "Backspace");
  expect(inputs).toEqual([]);
  expect(outline(e)).toBe('text "ab"\ntext "cd"');
});

test("a key pressed after a key a command claimed is not dropped", async () => {
  const e = start([keymap({ "Mod-b": [stay] })]);
  e.select({ anchor: { block: blockId(e, 0), offset: 1 } });
  await press(el, "Mod-b");
  await press(el, "Enter");
  expect(outline(e)).toBe('text "a"\ntext "b"\ntext "cd"');
});

test("a keydown no command claims sends the beforeinput the browser would", async () => {
  start();
  const inputs: string[] = [];
  el.addEventListener("beforeinput", (ev) => inputs.push((ev as InputEvent).inputType));
  for (const key of ["Enter", "Shift-Enter", "Backspace", "Delete", "Mod-b", "Tab"]) await press(el, key);
  expect(inputs).toEqual(["insertParagraph", "insertLineBreak", "deleteContentBackward", "deleteContentForward"]);
});

test("a marker's attrs are not the block's attributes, and a text's attrs are not its marks", () => {
  const callout = defineBlock("callout", { attrs: { tone: ["info", "warn"] } });
  const bold = defineMark("bold", { expands: true });
  editor = createEditor({ definitions: [callout, bold], doc: doc(marker(pid("c", 0), "callout", { tone: "warn" }), text(pid("c", 1), "hi", { bold: true })) }).mount(el);
  expect(outline(editor)).toBe('callout "hi"');
  const b = project(editor.doc, undefined, { schema: editor.schema }).children[0];
  expect(b?.kind === "block" ? b.inline.map((n) => n.kind === "text" ? n.attrs : null) : null).toEqual([{}]);
});
