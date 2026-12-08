// @vitest-environment jsdom
// Runs each example the README shows.
import { afterEach, expect, test } from "vitest";
import { fromHtml, markAt, type Editor } from "@zettel/editor";
import { kit, marks as defaultMarks } from "@zettel/kit";
import { highlightDef } from "../definitions.js";
import { callout, createCalloutEditor, highlight } from "../index.js";
import { caret, select, shape, type } from "../harness.js";
import { start, save } from "./start.js";
import { save as saveCallout } from "./out.js";
import { toolbar } from "./toolbar.js";
import { pair } from "./two-editors.js";

const editors: Editor[] = [];
const cleanups: (() => void)[] = [];
const box = (): HTMLElement => document.body.appendChild(document.createElement("div"));
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const e of editors.splice(0)) e.destroy();
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

test("start: the editor mounts its starting document, and the document reads back as HTML and Markdown", () => {
  const el = box();
  const editor = start(el);
  editors.push(editor);
  expect(el.querySelector("h1")?.textContent).toBe("Notes");
  expect(save(editor)).toEqual({ html: "<h1>Notes</h1><p>Some <strong>bold</strong> text.</p>", markdown: "# Notes\n\nSome **bold** text.\n" });
  caret(el.querySelector("p")!, 0);
  type(el, "Typed. ");
  expect(save(editor).markdown).toBe("# Notes\n\nTyped. Some **bold** text.\n");
});

test("out: an editor with the callout and highlight writes them as HTML and as Markdown", () => {
  const doc = fromHtml('<p>A <mark data-color="pink">highlight</mark>.</p><aside class="callout" data-tone="warn"><p>Careful</p></aside>', { ...kit, views: [...kit.views, callout, highlight] });
  const editor = createCalloutEditor({ doc }).mount(box());
  editors.push(editor);
  const { html, markdown } = saveCallout(editor);
  expect(html).toContain('<mark data-color="pink">highlight</mark>');
  expect(html).toContain('<aside class="callout" data-tone="warn">');
  expect(html).not.toContain("<button"); // drawn as output, the callout has no tone button
  expect(editor.schema.block("callout")).toBeDefined();
  expect(markdown).toBe("A ==highlight==.\n\n> [!warn]\n> Careful\n");
});

test("two editors: each types, and both end at the same document", () => {
  const left = box(), right = box();
  const [a, b] = pair(left, right);
  editors.push(a, b);
  caret(left.querySelector("p")!, 0);
  type(left, "Left. ");
  caret(right.querySelector("p")!, "Left. One document.".length);
  type(right, " Right.");
  expect(shape(a)).toBe('paragraph "Left. One document. Right."');
  expect(shape(b)).toBe(shape(a));
  expect(right.innerHTML).toBe(left.innerHTML);
});

test("toolbar: a button runs its command, shows as on inside the mark, and markAt reads the mark", async () => {
  const el = box(), bar = box();
  const editor = createCalloutEditor().mount(el);
  editors.push(editor);
  cleanups.push(toolbar(editor, bar));
  caret(el.querySelector("p")!, 0);
  type(el, "hello world");
  select(el.querySelector("p")!, 6, 11);
  const highlightButton = [...bar.querySelectorAll("button")].find((b) => b.textContent === "Highlight")!;
  const down = new MouseEvent("mousedown", { cancelable: true, bubbles: true });
  highlightButton.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  highlightButton.click();
  expect(el.querySelector("mark")?.textContent).toBe("world");
  expect(highlightButton.getAttribute("aria-pressed")).toBe("true");
  select(el.querySelector("p")!, 7, 9);
  expect(markAt(editor.state!, highlightDef)).toBe("yellow");
  select(el.querySelector("p")!, 0, 5);
  expect(markAt(editor.state!, highlightDef)).toBeUndefined();
  await new Promise((done) => setTimeout(done, 0)); // the selectionchange
  expect(highlightButton.getAttribute("aria-pressed")).toBe("false");
  select(el.querySelector("p")!, 6, 11);
  highlightButton.click();
  expect(el.querySelector("mark")).toBeNull();
  const boldButton = [...bar.querySelectorAll("button")].find((b) => b.textContent === "Bold")!;
  select(el.querySelector("p")!, 0, 5);
  boldButton.click();
  expect(el.querySelector("strong")?.textContent).toBe("hello");
  expect(boldButton.getAttribute("aria-pressed")).toBe("true");
  select(el.querySelector("p")!, 1, 4);
  expect(markAt(editor.state!, defaultMarks.bold)).toBe(true);
  select(el.querySelector("p")!, 3, 8);
  expect(markAt(editor.state!, defaultMarks.bold)).toBe(false);
});
