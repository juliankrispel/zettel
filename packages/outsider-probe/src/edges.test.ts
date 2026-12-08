// @vitest-environment jsdom
// What the public surface does at the edges of the probe: serialising, error messages, and the
// defaults that surprised.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineMark, deserialize, serialize, toHtml, view, type Editor, type Skip } from "@zettel/editor";
import { kit, markdownWriter, toMarkdown } from "@zettel/kit";
import { callout, calloutDef, calloutMd, createCalloutEditor, highlight, highlightDef, highlightMd } from "./index.js";
import { caret, drawn, firePaste, press, select, shape, type } from "./harness.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

const start = (opts: Parameters<typeof createEditor>[0] = {}): Editor => {
  editor?.destroy();
  el.replaceChildren();
  editor = createCalloutEditor({ peer: "me", ...opts }).mount(el);
  caret(el.querySelector("p")!, 0);
  return editor;
};
const ed = (): Editor => editor!;

// A callout holding "note", with a paragraph "inner" inside it, tone warn and "inner" highlighted.
const sample = async (): Promise<void> => {
  start();
  type(el, "note");
  await press(el, "c", { mod: true, shift: true });
  caret(el.querySelector("aside")!, "info".length + 4);
  await press(el, "Enter");
  type(el, "inner");
  el.querySelector<HTMLButtonElement>("button.callout-tone")!.click();
  select(el.querySelector("aside p")!, 0, 5);
  await press(el, "h", { mod: true, shift: true });
};

test("serialize/deserialize carry the callout, its tone and the highlight into a new editor", async () => {
  await sample();
  expect(shape(ed())).toBe('callout[tone=warn] "note"\n  paragraph "inner"');
  const saved = serialize(ed().doc);
  start({ doc: deserialize(saved) });
  expect(shape(ed())).toBe('callout[tone=warn] "note"\n  paragraph "inner"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="warn"><button type="button" class="callout-tone">warn</button>note<p><mark data-color="yellow">inner</mark></p></aside>');
});

test("the document as HTML: the callout and the highlight drawn by their views, without the tone button, and it pastes back", async () => {
  await sample();
  const html = toHtml(ed().doc, { ...kit, views: [...kit.views, callout, highlight] });
  expect(html).toBe('<aside class="callout" data-tone="warn">note<p><mark data-color="yellow">inner</mark></p></aside>');
  start();
  firePaste(el, "note\ninner", html);
  expect(shape(ed())).toBe('callout[tone=warn] "note"\n  paragraph "inner"');
  expect(el.querySelector<HTMLElement>("aside p mark")?.dataset["color"]).toBe("yellow");
});

test("the document as Markdown: the callout and the highlight written by their writers, and without them nothing is lost but said", async () => {
  await sample();
  const skips: Skip[] = [];
  const onSkip = (s: Skip): void => { skips.push(s); };
  expect(toMarkdown(ed().doc, { schema: ed().schema, writers: [calloutMd, highlightMd], onSkip })).toBe("> [!warn]\n> note\n>\n> ==inner==\n");
  expect(skips).toEqual([]);
  expect(toMarkdown(ed().doc, { schema: ed().schema, onSkip })).toBe("note\n\ninner\n");
  expect(skips).toEqual([
    { code: "no-markdown-spelling", detail: "block type 'callout'" },
    { code: "no-markdown-spelling", detail: "mark 'highlight'" },
  ]);
});

test("a writer's attributes and a mark writer's value are typed from the definition", () => {
  // @ts-expect-error -- `tone` is "info" | "warn", not a number
  markdownWriter(calloutDef, (attrs) => String(attrs.tone === 1));
  // @ts-expect-error -- the callout declares no `color`
  markdownWriter(calloutDef, (attrs) => String(attrs.color));
  // @ts-expect-error -- the highlight's value is a string
  markdownWriter(highlightDef, (value: number) => [String(value), ""]);
  // @ts-expect-error -- a mark writer returns two delimiters
  markdownWriter(highlightDef, () => "==");
  markdownWriter(defineMark("plain", { expands: true }), (value: true) => [String(value), ""]);
});

// MISSING EXPORT (found by reading the barrel and commands.ts, not by a failed attempt): a block
// attribute can only be changed from inside its own view (`ctx.setAttr`). No exported command or op
// sets one (`split`'s `attrs` sets them on a NEW block only; view-dom's commands use model's
// `setIslandAttr`), so a "set tone" key or toolbar button outside the callout cannot be written.
test.skip("a command that sets the callout's tone -- needs a `setAttr(block, name, value)` command or model's `setIslandAttr`", () => {});

test("a pasted tone outside the enum is dropped, not refused: the callout has no tone", () => {
  start();
  firePaste(el, "x", '<aside class="callout" data-tone="danger"><p>x</p></aside>');
  expect(shape(ed())).toBe('callout\n  paragraph "x"');
});

test("a definition that contains a name no block provides is refused when the editor is created", () => {
  const bad = view({ ...calloutDef, contains: ["paragraf"] }, () => document.createElement("aside"));
  expect(() => createEditor({ ...kit, views: [...kit.views, bad] })).toThrow('schema: "callout" contains "paragraf", which no block or group provides');
});

test("a mark named like one of the kit's but declared differently is refused", () => {
  const bold = view({ kind: "mark", name: "bold", expands: false } as const, () => document.createElement("b"));
  expect(() => createEditor({ ...kit, views: [...kit.views, bold] })).toThrow('schema: two definitions named "bold"');
});

test("turning a callout that holds a paragraph back into a paragraph: the paragraph cannot hold it, so it is drawn beside", async () => {
  start();
  type(el, "note");
  await press(el, "c", { mod: true, shift: true });
  caret(el.querySelector("aside")!, "info".length + 4);
  await press(el, "Enter");
  type(el, "inner");
  caret(el.querySelector("aside")!, "info".length + 1);
  await press(el, "c", { mod: true, shift: true });
  expect(shape(ed())).toBe('paragraph "note"\nparagraph "inner"');
});

test("Mod-Shift-h at a collapsed caret does nothing: a valued mark cannot be armed for the next typed text", async () => {
  start();
  type(el, "ab");
  await press(el, "h", { mod: true, shift: true });
  type(el, "c");
  expect(drawn(el)).toBe("<p>abc</p>");
});
