// @vitest-environment jsdom
// `createEditor()` alone is a plain-text editor: one block type, `text`, and no marks.
import { afterEach, beforeEach, expect, test } from "vitest";
import { materialize } from "@zettel/model";
import { createEditor, walkBlocks, type Editor } from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

test("createEditor() mounts, types, and Enter splits the text into a second text block", () => {
  editor = createEditor({ peer: "me" }).mount(el);
  editor.type("hello");
  el.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
  editor.type("world");
  expect(walkBlocks(editor.doc).map((b) => [b.type, b.text])).toEqual([["text", "hello"], ["text", "world"]]);
  expect(materialize(editor.doc)).toBe(" hello world");
});

test("createEditor()'s schema declares exactly one block, `text`, and no marks", () => {
  const { schema } = createEditor();
  expect([schema.textBlock, Object.keys(schema.data.blocks), Object.keys(schema.data.marks)]).toEqual(["text", ["text"], []]);
});
