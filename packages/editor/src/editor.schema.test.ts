// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { defineBlock, doc, marker, pid, text, type Doc, type Skip } from "@zettel/model";
import { blocks as defaultBlocks, kit, marks as defaultMarks, setBlockType } from "@zettel/kit";
import { createEditor, setMark, toggleMark, view, type Editor, type Vocabulary } from "./index.js";

// createEditor hands the schema of its vocabulary to the surface it mounts: the rendered nesting
// follows it. Under the kit's a blockquote holds a paragraph; under `headingsOnly` it does not.

const drawn = (tag: string) => () => document.createElement(tag);
const headingsOnly: Vocabulary = {
  textBlock: defaultBlocks.paragraph,
  views: [view(defaultBlocks.paragraph, drawn("p")), view(defaultBlocks.heading, drawn("h1")), view(defineBlock("blockquote", { contains: ["heading"] }), drawn("blockquote"))],
};

const A = pid("a", 0), P = pid("p", 0);
const fixture = (): Doc => doc(marker(A, "blockquote"), marker(P, "paragraph", {}, A), text(pid("p", 1), "para"));

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

test("with no doc, the editor starts with one block of the schema's text block", () => {
  editor = createEditor({ textBlock: defineBlock("line") }).mount(el);
  const types: string[] = [];
  for (const r of editor.doc.store.runs()) if (r.kind === "marker" && !r.deleted) types.push(r.markerType);
  expect(types).toEqual(["line"]);
});

test("with the kit the paragraph renders inside the blockquote", () => {
  editor = createEditor({ ...kit, doc: fixture() }).mount(el);
  expect(el.querySelector("blockquote p")?.textContent).toBe("para");
});

test("a mark or block the schema does not declare: toggleMark, setMark and setBlockType change nothing and report nothing", () => {
  const skips: Skip[] = [];
  editor = createEditor({ doc: doc(marker(P, "paragraph"), text(pid("p", 1), "hello")), textBlock: defineBlock("paragraph"), onSkip: (s) => skips.push(s) }).mount(el);
  editor.selectAll();
  const before = editor.doc;
  editor.run(toggleMark(defaultMarks.italic));
  editor.run(setMark(defaultMarks.link, "https://x"));
  editor.run(setBlockType(defaultBlocks.heading));
  expect([editor.doc === before, skips]).toEqual([true, []]);
});

test("with a custom schema the paragraph the blockquote cannot hold renders outside it", () => {
  editor = createEditor({ ...headingsOnly, doc: fixture() }).mount(el);
  expect(el.querySelector("blockquote p")).toBeNull();
  expect(el.querySelector("p")?.textContent).toBe("para");
});
