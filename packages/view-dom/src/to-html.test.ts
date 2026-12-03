// @vitest-environment jsdom
// The document as HTML: drawn by the editor's views, less the editing. The oracle is the round
// trip: the HTML pasted into an empty surface of the same schema and views reads as the same
// outline, and draws as the same HTML.
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, apply, createSchema, defaultDefinitions, defineBlock, doc, inlineObject, island, marker, pid, text, tx, type Doc, type IslandRun, type PositionId, type Run, type Schema } from "@zettel/model";
import { project, type ChildNode } from "@zettel/projection";
import { figure } from "@zettel/island-figure";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { toHtml } from "./to-html.js";
import { renderInert } from "./render.js";
import { view, type View } from "./islands/island-view.js";

const schema = createSchema({ name: "to-html", version: 1, textBlock: "paragraph", use: [defaultDefinitions, figure.definition] });
const views: readonly View[] = [...defaultViews, figure];

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.body.appendChild(document.createElement("div")); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); window.getSelection()?.removeAllRanges(); });

type Value = string | number | boolean;
interface Spec {
  readonly type: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, Value>>;
  readonly marks?: readonly (readonly [number, number, string, Value?])[];
  readonly island?: IslandRun;
  readonly kids?: readonly Spec[];
}
// A document of `specs`, blocks in document order, each block's attributes and marks written as
// mark ops over its marker and its text.
const build = (specs: readonly Spec[], s: Schema = schema): Doc => {
  const runs: Run[] = [];
  const marks: [number, number, string, Value | undefined][] = [];
  let at = 0;
  let n = 0;
  const next = (): PositionId => pid("t", (n += 100));
  const walk = (b: Spec, parent?: PositionId): void => {
    const id = next();
    runs.push(marker(id, b.type, {}, parent));
    for (const [name, value] of Object.entries(b.attrs ?? {})) marks.push([at, at + 1, name, value]);
    at++;
    if (b.text !== undefined) {
      for (const [from, to, type, value] of b.marks ?? []) marks.push([at + from, at + to, type, value]);
      runs.push(text(next(), b.text));
      at += b.text.length;
    }
    if (b.island !== undefined) { runs.push(b.island); at++; }
    for (const kid of b.kids ?? []) walk(kid, id);
  };
  for (const b of specs) walk(b);
  const d = doc(...runs);
  return marks.length === 0 ? d : apply(d, tx({ origin: "seed", peer: "t" }, ...marks.map(([from, to, type, value], i) => addMark(d, from, to, type, pid("mk", i), value, undefined, s))));
};

// One line per block as `type[attr=value] "text"`, children indented (as @zettel/editor's `outline`).
const outline = (d: Doc, s: Schema = schema): string => {
  const lines: string[] = [];
  const walk = (b: ChildNode, depth: number): void => {
    const attrs = b.kind === "block" ? Object.entries(b.attrs ?? {}).map(([k, v]) => `${k}=${String(v)}`).join(",") : "";
    const own = b.kind === "block" ? b.inline.map((i) => i.kind === "text" ? i.text : `{${i.kind === "island" ? i.islandType : i.objectType}}`).join("") : "";
    lines.push(`${"  ".repeat(depth)}${b.kind === "shadow" ? `(${b.blockType})` : b.blockType}${attrs && `[${attrs}]`}${own && ` "${own}"`}`);
    for (const c of b.children) walk(c, depth + 1);
  };
  for (const c of project(d, undefined, { schema: s }).children) walk(c, 0);
  return lines.join("\n");
};

// `html` pasted into an empty paragraph of a fresh surface: the document it leaves.
const pasted = (html: string, s: Schema = schema, v: readonly View[] = views): Doc => {
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("e", 0), "paragraph")), { peer: "paste", schema: s, views: v });
  const range = document.createRange();
  range.setStart(root.querySelector("p") ?? root, 0);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/html" ? html : type === "text/plain" ? "x" : "" } });
  root.dispatchEvent(event);
  return handle.getDoc();
};

const caption = doc(marker(pid("c", 0), "paragraph"), text(pid("c", 1), "A caption"));
const ASSET = `assets/${"a".repeat(64)}.png`;

const vocabulary = (): Doc => build([
  { type: "heading", text: "Title" },
  { type: "heading-2", text: "Sub" },
  { type: "heading-3", text: "Subsub" },
  { type: "paragraph", text: "bold italic link under strike code", marks: [[0, 4, "bold"], [5, 11, "italic"], [12, 16, "link", "https://example.com"], [17, 22, "underline"], [23, 29, "strikethrough"], [30, 34, "code"]] },
  { type: "list", kids: [
    { type: "list-item", text: "one", kids: [{ type: "list", kids: [{ type: "list-item", text: "nested" }] }] },
    { type: "list-item", text: "two" },
  ] },
  { type: "ordered-list", attrs: { start: 3 }, kids: [{ type: "list-item", text: "three" }, { type: "list-item", text: "four" }] },
  { type: "list", kids: [
    { type: "list-item", text: "done", attrs: { checked: true } },
    { type: "list-item", text: "todo", attrs: { checked: false } },
  ] },
  { type: "blockquote", kids: [{ type: "paragraph", text: "q1" }, { type: "paragraph", text: "q2" }] },
  { type: "details", text: "sum", kids: [{ type: "paragraph", text: "body" }] },
  { type: "code", text: "let x = 1;", attrs: { lang: "ts" } },
]);

test("the default vocabulary: no editing attribute, no control, and the round trip gives the same outline and the same HTML", () => {
  const d = vocabulary();
  // The controls are drawn: the task boxes and the details toggle.
  const drawn = renderInert(project(d, undefined, { schema }), { views });
  expect(drawn.querySelectorAll("input[type=checkbox]").length).toBe(2);
  expect(drawn.querySelectorAll("button.z-details-toggle").length).toBe(1);
  const html = toHtml(d, { schema, views });
  expect(html).toBe(
    "<h1>Title</h1><h2>Sub</h2><h3>Subsub</h3>"
    + '<p><strong>bold</strong> <em>italic</em> <a href="https://example.com">link</a> <u>under</u> <s>strike</s> <code>code</code></p>'
    + "<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul>"
    + '<ol start="3"><li>three</li><li>four</li></ol>'
    + '<ul><li class="z-task-list-item" data-z-checked="true">done</li><li class="z-task-list-item" data-z-checked="false">todo</li></ul>'
    + "<blockquote><p>q1</p><p>q2</p></blockquote>"
    + "<details><summary>sum</summary><p>body</p></details>"
    + '<pre data-lang="ts">let x = 1;</pre>',
  );
  for (const bookkeeping of ["data-z=", "data-z-shadow", "data-z-slot", "data-z-island", "contenteditable", "data-z-task-checkbox", "z-details-toggle", "<input", ' id="']) expect(html).not.toContain(bookkeeping);
  expect(html).toContain('<li class="z-task-list-item" data-z-checked="true">done</li>');
  expect(html).toContain('<li class="z-task-list-item" data-z-checked="false">todo</li>');
  const back = pasted(html);
  expect(outline(back)).toBe(outline(d));
  expect(toHtml(back, { schema, views })).toBe(html);
});

// The caret filler stays: an empty block draws as the editor draws it, and pastes back empty. An
// empty document is read as one empty text block.
test("an empty document and an empty paragraph", () => {
  expect(toHtml(doc())).toBe("<p><br></p>");
  expect(toHtml(build([{ type: "paragraph" }]))).toBe("<p><br></p>");
  expect(outline(pasted("<p><br></p>"))).toBe("paragraph");
});

// A list item stored where a list must hold it is drawn inside a list the reading supplies (a
// shadow). Its key goes; the list stays, and pastes back as a real list.
test("a shadow container loses its key, and pastes back as a real list", () => {
  const d = build([{ type: "list-item", text: "lone" }]);
  expect(renderInert(project(d, undefined, { schema }), { views }).querySelectorAll("[data-z-shadow]").length).toBe(1);
  const html = toHtml(d, { schema, views });
  expect(html).toBe("<ul><li>lone</li></ul>");
  expect(outline(d)).toBe('(list)\n  list-item "lone"');
  expect(outline(pasted(html))).toBe('list\n  list-item "lone"');
});

// PINNED, not round-tripping: paste trims a block's leading and trailing whitespace as source
// formatting.
test("a block's leading and trailing spaces are drawn, and trimmed by paste", () => {
  const html = toHtml(build([{ type: "paragraph", text: " a " }]), { schema, views });
  expect(html).toBe("<p> a </p>");
  expect(outline(pasted(html))).toBe('paragraph "a"');
});

// PINNED, not round-tripping exactly: an island sits in its host text block, so a figure is drawn
// inside a <p>, which HTML cannot hold. The parser closes the <p> at the <figure>, so the paste
// reads an empty paragraph before the figure's host and one after it. The island is kept whole,
// with what its view drew (the resize handle, the image's status).
test("a figure is kept whole inside its host paragraph, and pastes back between two empty paragraphs", () => {
  const d = build([{ type: "paragraph", island: island(pid("f", 0), "figure", { asset: ASSET, alt: "Map" }, { caption, media: doc() }) }]);
  const html = toHtml(d, { schema, views });
  expect(html).toMatch(/^<p><figure tabindex="0"[^>]*><div class="fig-media"[^>]*><img src="assets\/a{64}\.png" alt="Map"/);
  expect(html).toContain('<button type="button" class="figure-resize"');
  expect(html).toContain("<p>A caption</p></figcaption></figure></p>");
  for (const bookkeeping of ["data-z=", "data-z-slot", "data-z-island", "contenteditable"]) expect(html).not.toContain(bookkeeping);
  const back = pasted(html);
  expect(outline(back)).toBe('paragraph\nparagraph "{figure}"\nparagraph');
  expect([...back.store.runs()].some((r) => r.kind === "island" && r.props["asset"] === ASSET && r.props["alt"] === "Map")).toBe(true);
});

test("everything a block view drew around its text is left out, not only what it marked non-editable", () => {
  const note = defineBlock("note");
  const s = createSchema({ name: "note", version: 1, textBlock: "paragraph", use: [defaultDefinitions, note] });
  const v = [...defaultViews, view(note, () => {
    const el = document.createElement("div");
    el.className = "note";
    const label = document.createElement("span");
    label.textContent = "Note: ";
    el.append(label);
    return el;
  }, { fromHtml: (el) => el.matches("div.note") ? {} : null })];
  const d = build([{ type: "note", text: "hi" }], s);
  const html = toHtml(d, { schema: s, views: v });
  expect(html).toBe('<div class="note">hi</div>');
  expect(outline(pasted(html, s, v), s)).toBe('note "hi"');
});

// PINNED, not round-tripping: the mention view reads nothing back from HTML (it has no
// `fromHtml`), so its chip pastes as its text.
test("a mention is drawn as its chip, and pastes back as the chip's text", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hi "), inlineObject(pid("m", 10), "mention", { seat: "ann" }));
  const html = toHtml(d, { schema, views });
  expect(html).toBe('<p>hi <span class="mention" data-seat="ann" title="ann">@ann</span></p>');
  expect(outline(pasted(html))).toBe('paragraph "hi @ann"');
});
