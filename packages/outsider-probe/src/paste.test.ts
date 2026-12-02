// @vitest-environment jsdom
// Paste with no handler of our own: the views' `fromHtml` is all the probe adds.
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Editor } from "@zettel/editor";
import { createCalloutEditor } from "./index.js";
import { caret, firePaste, press, shape, type } from "./harness.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

const start = (): Editor => {
  editor?.destroy();
  el.replaceChildren();
  editor = createCalloutEditor({ peer: "me" }).mount(el);
  caret(el.querySelector("p")!, 0);
  return editor;
};
const ed = (): Editor => editor!;

const HAND = '<aside class="callout" data-tone="warn"><p>be <mark data-color="pink">careful</mark></p></aside>';

test("hand-written callout HTML pasted into an empty paragraph replaces it with the callout", () => {
  start();
  firePaste(el, "be careful", HAND);
  expect(shape(ed())).toBe('callout[tone=warn]\n  paragraph "be careful"');
  expect(el.querySelector<HTMLElement>("mark")?.dataset["color"]).toBe("pink");
});

test("callout HTML pasted into a paragraph with text: the callout lands after it", () => {
  start();
  type(el, "hello");
  firePaste(el, "be careful", HAND);
  expect(shape(ed())).toBe('paragraph "hello"\ncallout[tone=warn]\n  paragraph "be careful"');
});

test("callout HTML pasted into a list item: the list cannot hold a callout, so its text joins the item", async () => {
  start();
  type(el, "- one");
  expect(shape(ed())).toBe('list\n  list-item "one"');
  firePaste(el, "be careful", HAND);
  expect(shape(ed())).toBe('list\n  list-item "onebe careful"');
  expect(el.querySelector<HTMLElement>("li mark")?.dataset["color"]).toBe("pink");
});

test("callout HTML pasted into a callout: the callout cannot hold a callout, so its paragraph lands inside", async () => {
  start();
  type(el, "note");
  await press(el, "c", { mod: true, shift: true });
  caret(el.querySelector("aside")!, "info".length + 4);
  firePaste(el, "be careful", HAND);
  expect(shape(ed())).toBe('callout "note"\n  paragraph "be careful"');
});

test("copy/paste round trip: the editor's own drawn HTML pastes back as the same callout, tone and all, without the button's label", async () => {
  start();
  type(el, "note");
  await press(el, "c", { mod: true, shift: true });
  el.querySelector<HTMLButtonElement>("button.callout-tone")!.click();
  // Core writes no clipboard of its own, so a browser's native copy carries the drawn DOM; the
  // surface's innerHTML stands in for that copy here (jsdom has no native copy).
  const copied = el.innerHTML;
  start();
  firePaste(el, "note", copied);
  expect(shape(ed())).toBe('callout[tone=warn] "note"');
});

test("a highlight pasted from HTML keeps its colour; a <mark> without one reads as yellow", () => {
  start();
  firePaste(el, "a b", '<p><mark data-color="green">a</mark> <mark>b</mark></p>');
  expect([...el.querySelectorAll("mark")].map((m) => m.dataset["color"])).toEqual(["green", "yellow"]);
});
