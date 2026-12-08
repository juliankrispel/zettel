// @vitest-environment jsdom
// The kit's views drawn as output: the whole default vocabulary round trip, a code block's leading
// newline, and the mention chip. Core's output mode (no controls, no requests, shadows, host block
// views, islands) is in packages/view-dom/src/to-html.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, apply, createSchema, doc, inlineObject, marker, pid, text, tx, type Doc, type IslandRun, type PositionId, type Run, type Schema } from "@zettel/model";
import { project, type ChildNode } from "@zettel/projection";
import { figure, file, kitDefinitions, table } from "@zettel/test-islands";
import { mount, renderInert, type MountHandle, type View } from "@zettel/view-dom";
import { toHtml } from "@zettel/test-islands/bound";
import { kit } from "./index.js";

const schema = createSchema({ name: "to-html", version: 1, textBlock: "paragraph", use: [kitDefinitions, figure.definition, file.definition, table.definition] });
const views: readonly View[] = [...kit.views, figure, file, table];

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

test("the default vocabulary: drawn as output, and the round trip gives the same outline and the same HTML", () => {
  const d = vocabulary();
  // In an editor the same views draw controls: the task boxes and the details toggle.
  const drawn = renderInert(project(d, undefined, { schema }), { views });
  expect(drawn.querySelectorAll("input.z-task-checkbox").length).toBe(2);
  expect(drawn.querySelectorAll("button.z-details-toggle").length).toBe(1);
  const html = toHtml(d, { schema, views });
  expect(html).toBe(
    "<h1>Title</h1><h2>Sub</h2><h3>Subsub</h3>"
    + '<p><strong>bold</strong> <em>italic</em> <a href="https://example.com">link</a> <u>under</u> <s>strike</s> <code>code</code></p>'
    + "<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul>"
    + '<ol start="3"><li>three</li><li>four</li></ol>'
    + '<ul><li class="z-task-list-item" data-z-checked="true"><input type="checkbox" checked="" disabled="">done</li>'
    + '<li class="z-task-list-item" data-z-checked="false"><input type="checkbox" disabled="">todo</li></ul>'
    + "<blockquote><p>q1</p><p>q2</p></blockquote>"
    + "<details><summary>sum</summary><p>body</p></details>"
    + '<pre data-lang="ts">let x = 1;</pre>',
  );
  const back = pasted(html);
  expect(outline(back)).toBe(outline(d));
  expect(toHtml(back, { schema, views })).toBe(html);
  // The box alone carries the state back: without data-z-checked a checked box still reads as checked.
  expect(outline(pasted('<ul><li><input type="checkbox" checked="" disabled="">done</li></ul>'))).toBe('list\n  list-item[checked=true] "done"');
});

// The HTML parser drops a newline straight after <pre>, so a code block whose text starts with one
// is written with one more.
test("a code block whose text starts with a newline keeps it", () => {
  const d = build([{ type: "code", text: "\nx" }]);
  const html = toHtml(d, { schema, views });
  expect(html).toBe("<pre>\n\nx</pre>");
  expect(outline(pasted(html))).toBe(outline(d));
});

// PINNED, not round-tripping: the mention view reads nothing back from HTML (it has no
// `fromHtml`), so its chip pastes as its text.
test("a mention is drawn as its chip, and pastes back as the chip's text", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hi "), inlineObject(pid("m", 10), "mention", { seat: "ann" }));
  const html = toHtml(d, { schema, views });
  expect(html).toBe('<p>hi <span class="mention" data-seat="ann" title="ann">@ann</span></p>');
  expect(outline(pasted(html))).toBe('paragraph "hi @ann"');
});
