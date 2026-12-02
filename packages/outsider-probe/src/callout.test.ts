// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Editor } from "@zettel/editor";
import { createCalloutEditor } from "./index.js";
import { caret, drawn, press, select, shape, type } from "./harness.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

const start = (): Editor => {
  editor = createCalloutEditor({ peer: "me" }).mount(el);
  return editor;
};
const ed = (): Editor => editor!;
const TONE = "info".length; // the tone button's label is text in the aside, before the block's own

// One callout reading `s`, typed into the empty paragraph and turned with Mod-Shift-c.
const calloutOf = async (s: string): Promise<void> => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, s);
  await press(el, "c", { mod: true, shift: true });
};

test("the views extend the default schema: callout is allowed at the top level and highlight is a mark", () => {
  start();
  expect(ed().schema.data.root).toContain("callout");
  expect(ed().schema.block("callout")?.contains).toEqual(["paragraph", "list", "ordered-list"]);
  expect(ed().schema.mark("highlight")).toEqual({ kind: "mark", name: "highlight", expands: true, value: "string" });
});

test("Mod-Shift-c turns a paragraph into a callout drawn as an aside, and back", async () => {
  await calloutOf("hello");
  expect(shape(ed())).toBe('callout "hello"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello</aside>');
  await press(el, "c", { mod: true, shift: true });
  expect(shape(ed())).toBe('paragraph "hello"');
  expect(drawn(el)).toBe("<p>hello</p>");
});

test("the tone button sets the tone attribute as one undo step", async () => {
  await calloutOf("hello");
  el.querySelector<HTMLButtonElement>("button.callout-tone")!.click();
  expect(shape(ed())).toBe('callout[tone=warn] "hello"');
  expect(el.querySelector("aside")!.dataset["tone"]).toBe("warn");
  ed().undo();
  expect(shape(ed())).toBe('callout "hello"');
});

test("Enter in the callout's own text makes a paragraph inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 2);
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "he"\n  paragraph "llo"');
});

test("Enter at the end of a paragraph inside a callout makes another paragraph inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 2);
  await press(el, "Enter");
  caret(el.querySelector("aside p")!, 3);
  await press(el, "Enter");
  type(el, "x");
  expect(shape(ed())).toBe('callout "he"\n  paragraph "llo"\n  paragraph "x"');
});

test("Enter in an empty last paragraph of a callout leaves the callout", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph');
  await press(el, "Enter");
  type(el, "out");
  expect(shape(ed())).toBe('callout "hello"\nparagraph "out"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello</aside><p>out</p>');
});

test("Backspace at the start of an empty callout turns it back into a paragraph", async () => {
  await calloutOf("");
  expect(shape(ed())).toBe("callout");
  caret(el.querySelector("aside")!, TONE);
  await press(el, "Backspace");
  expect(shape(ed())).toBe("paragraph");
});

test("a list typed inside a callout stays inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  type(el, "- one");
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"');
});

test("Mod-Shift-h highlights the selection, and again removes it", async () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "hello world");
  select(el.querySelector("p")!, 6, 11);
  await press(el, "h", { mod: true, shift: true });
  expect(drawn(el)).toBe('<p>hello <mark data-color="yellow">world</mark></p>');
  select(el.querySelector("p")!, 6, 11);
  await press(el, "h", { mod: true, shift: true });
  expect(drawn(el)).toBe("<p>hello world</p>");
});

test("typing !!! and a space at the start of a paragraph makes a callout", async () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "!!! hi");
  expect(shape(ed())).toBe('callout "hi"');
  ed().undo();
  ed().undo();
  expect(shape(ed())).toBe('paragraph "!!!"');
});
