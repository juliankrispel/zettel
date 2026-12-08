// @vitest-environment jsdom
// The document as HTML: drawn by the editor's views told they draw output, less core's own
// attributes. The oracle is the round trip: the HTML pasted into an empty surface of the same
// schema and views reads as the same outline, and draws as the same HTML.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addMark, apply, createSchema, defineBlock, doc, island, marker, pid, text, tx, type Doc, type IslandRun, type PositionId, type Run, type Schema } from "@zettel/model";
import { project, type ChildNode } from "@zettel/projection";
import { cellKey, figure, file, kitDefinitions, table, tableIsland } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { kit } from "@zettel/kit";
import { toHtml } from "@zettel/test-islands/bound";
import { renderInert } from "./render.js";
import { view, type View } from "./islands/island-view.js";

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

// How the kit's views draw as output (the default vocabulary's round trip, a code block's leading
// newline) is in packages/kit/src/to-html.test.ts; the mention chip in
// packages/review/src/mention.test.ts.

// The caret filler stays: an empty block draws as the editor draws it, and pastes back empty. An
// empty document is read as one empty text block.
test("an empty document and an empty paragraph", () => {
  expect(toHtml(doc())).toBe("<p><br></p>");
  const d = build([{ type: "paragraph" }, { type: "paragraph", text: "b" }]);
  const html = toHtml(d, { schema, views });
  expect(html).toBe("<p><br></p><p>b</p>");
  expect(outline(pasted(html))).toBe('paragraph\nparagraph "b"');
});

const fileProps = { asset: `assets/${"b".repeat(64)}.bin`, name: "report.pdf", bytes: 2048 };
const cell = doc(marker(pid("x", 0), "paragraph"), text(pid("x", 1), "cell"));
const whole = (): Doc => build([
  { type: "paragraph", text: "hi " },
  { type: "paragraph", island: island(pid("f", 0), "figure", { asset: ASSET, alt: "Map" }, { caption, media: doc() }) },
  { type: "paragraph", island: island(pid("g", 0), "file", fileProps) },
  { type: "paragraph", island: tableIsland(pid("h", 0), [pid("r", 0)], [pid("c", 0)], { [cellKey(pid("r", 0), pid("c", 0))]: cell }) },
]);

test("a whole vocabulary drawn as output carries no control, status or editing attribute", () => {
  const html = toHtml(vocabulary(), { schema, views }) + toHtml(whole(), { schema, views });
  for (const editing of ["<button", "tabindex", "aria-busy", "Syncing", "Retry", "contenteditable", "data-z=", "data-z-island", "data-z-slot", "data-z-shadow", ' id="']) expect(html).not.toContain(editing);
  expect(toHtml(whole(), { schema, views })).toBe(
    "<p>hi </p>"
    + `<p><figure style="margin-inline: 0; max-width: 100%;"><div class="fig-media" style="position: relative; width: fit-content; max-width: 100%;"><img src="${ASSET}" alt="Map" style="display: block; max-width: 100%; height: auto;"></div><figcaption><p>A caption</p></figcaption></figure></p>`
    + `<p><div class="file-element"><a class="file-download" href="${fileProps.asset}" download="report.pdf" style="font:14px/1.4 var(--font-talk,system-ui);display:flex;align-items:center;gap:12px;padding:12px 16px;border:1px solid currentColor;border-radius:6px;color:inherit;text-decoration:none;max-width:100%;box-sizing:border-box"><span aria-hidden="true">↓</span><span style="min-width:0;overflow-wrap:anywhere"><strong>report.pdf</strong><small style="display:block;opacity:.7">2.0 KB · Download</small></span></a></div></p>`
    + "<p><table><tr><td><p>cell</p></td></tr></table></p>",
  );
});

test("drawing as output makes no request; drawing for an editor does", () => {
  const fetch = vi.fn(async () => new Response(null));
  vi.stubGlobal("fetch", fetch);
  try {
    toHtml(whole(), { schema, views });
    expect(fetch).not.toHaveBeenCalled();
    renderInert(project(whole(), undefined, { schema }), { views });
    expect(fetch).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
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
// reads an empty paragraph before the figure's host and one after it.
test("a figure is drawn as its image and caption inside its host paragraph, and pastes back between two empty paragraphs", () => {
  const d = build([{ type: "paragraph", island: island(pid("f", 0), "figure", { asset: ASSET, alt: "Map" }, { caption, media: doc() }) }]);
  const html = toHtml(d, { schema, views });
  expect(html).toMatch(/^<p><figure style="[^"]*"><div class="fig-media" style="[^"]*"><img src="assets\/a{64}\.png" alt="Map"[^>]*><\/div><figcaption><p>A caption<\/p><\/figcaption><\/figure><\/p>$/);
  const back = pasted(html);
  expect(outline(back)).toBe('paragraph\nparagraph "{figure}"\nparagraph');
  expect([...back.store.runs()].some((r) => r.kind === "island" && r.props["asset"] === ASSET && r.props["alt"] === "Map")).toBe(true);
});

test("a figure with no caption text draws no figcaption", () => {
  const empty = doc(marker(pid("c", 0), "paragraph"));
  const html = toHtml(build([{ type: "paragraph", island: island(pid("f", 0), "figure", { asset: ASSET }, { caption: empty, media: doc() }) }]), { schema, views });
  expect(html).not.toContain("figcaption");
});

test("what a host block view draws beside its text stays; a control it draws only in an editor does not", () => {
  const card = defineBlock("card");
  const s = createSchema({ name: "card", version: 1, textBlock: "paragraph", use: [kitDefinitions, card] });
  const v = [...kit.views, view(card, (_attrs, ctx) => {
    const el = document.createElement("div");
    el.className = "card";
    const image = document.createElement("img");
    image.src = "pic.png";
    image.alt = "Pic";
    const body = document.createElement("div");
    const caption = document.createElement("small");
    caption.textContent = "Photo: me";
    el.append(image, body, caption);
    ctx.text(body);
    if (ctx.editable) el.append(Object.assign(document.createElement("button"), { textContent: "Edit" }));
    return el;
  })];
  const d = build([{ type: "card", text: "hi" }], s);
  expect(renderInert(project(d, undefined, { schema: s }), { views: v }).querySelector("button")).not.toBeNull();
  expect(toHtml(d, { schema: s, views: v })).toBe('<div class="card"><img src="pic.png" alt="Pic"><div>hi</div><small>Photo: me</small></div>');
});
