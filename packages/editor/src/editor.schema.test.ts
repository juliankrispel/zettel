// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { createSchema, defineBlock, doc, marker, pid, text, type Doc, type Skip } from "@zettel/model";
import { createEditor, defaultBlocks, defaultMarks, setBlockType, setMark, toggleMark, type Editor } from "./index.js";

// createEditor hands its schema to the surface it mounts: the rendered nesting follows it.
// Under the default schema a blockquote holds a paragraph; under `headingsOnly` it does not.

const headingsOnly = createSchema({
  name: "headings-only", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineBlock("heading"), defineBlock("blockquote", { contains: ["heading"] })],
});

const A = pid("a", 0), P = pid("p", 0);
const fixture = (): Doc => doc(marker(A, "blockquote"), marker(P, "paragraph", {}, A), text(pid("p", 1), "para"));

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

test("with no doc, the editor starts with one block of the schema's text block", () => {
  const lines = createSchema({ name: "lines", version: 1, textBlock: "line", use: defineBlock("line") });
  editor = createEditor({ schema: lines }).mount(el);
  const types: string[] = [];
  for (const r of editor.doc.store.runs()) if (r.kind === "marker" && !r.deleted) types.push(r.markerType);
  expect(types).toEqual(["line"]);
});

test("without a schema the paragraph renders inside the blockquote", () => {
  editor = createEditor({ doc: fixture() }).mount(el);
  expect(el.querySelector("blockquote p")?.textContent).toBe("para");
});

test("a mark or block the schema does not declare: toggleMark, setMark and setBlockType change nothing and report nothing", () => {
  const skips: Skip[] = [];
  const bare = createSchema({ name: "bare", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph")] });
  editor = createEditor({ doc: doc(marker(P, "paragraph"), text(pid("p", 1), "hello")), schema: bare, onSkip: (s) => skips.push(s) }).mount(el);
  editor.selectAll();
  const before = editor.doc;
  editor.run(toggleMark(defaultMarks.italic));
  editor.run(setMark(defaultMarks.link, "https://x"));
  editor.run(setBlockType(defaultBlocks.heading));
  expect([editor.doc === before, skips]).toEqual([true, []]);
});

test("with a custom schema the paragraph the blockquote cannot hold renders outside it", () => {
  editor = createEditor({ doc: fixture(), schema: headingsOnly }).mount(el);
  expect(el.querySelector("blockquote p")).toBeNull();
  expect(el.querySelector("p")?.textContent).toBe("para");
});
