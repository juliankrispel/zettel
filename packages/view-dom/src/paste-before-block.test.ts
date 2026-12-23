// @vitest-environment jsdom
// A block paste at the start of a line goes in before that line's block (Julian 2026-12-19, "Paste
// goes before"). The block keeps its id, type, attributes and text; when the paste would leave it
// with nothing, it is replaced. Before, the pasted blocks went in after its marker and the block
// was left empty above them (an empty line, then P, then Before), over a selected island too.
import { test, expect } from "vitest";
import { apply, doc, marker, text, pid, tx, type Doc } from "@zettel/model";
import { rootBlocks } from "@zettel/projection";
import { figureIsland, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { probe } from "./testing.js";

// "Before" 0..6 | figure line 7, figure 8 | "The end." 9..17 | empty line 18.
const page = (): Doc => doc(
  marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"),
  marker(pid("pf", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
  marker(pid("pe", 0), "paragraph"), text(pid("e", 0), "The end."),
  marker(pid("pz", 0), "paragraph"),
);
// A js code block "let x" 0..5, then "y" 6..7.
const code = (): Doc => {
  const d = doc(marker(pid("c0", 0), "code"), text(pid("c", 0), "let x"), marker(pid("py", 0), "paragraph"), text(pid("y", 0), "y"));
  return apply(d, tx({ origin: "seed", peer: "c" }, addMark(d, 0, 1, "lang", pid("c", 50), "js")));
};

// A paragraph "x" 0..1, then a heading "Title" 2..7.
const paraThenHeading = (): Doc => doc(marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "x"), marker(pid("h0", 0), "heading"), text(pid("h", 0), "Title"));
// A blockquote 0 holding a paragraph "quoted" 1..7, then a paragraph "after" 8..13.
const quote = (): Doc => doc(
  marker(pid("bq", 0), "blockquote"), marker(pid("qp", 0), "paragraph", {}, pid("bq", 0)), text(pid("q", 0), "quoted"),
  marker(pid("pa", 0), "paragraph"), text(pid("z", 0), "after"),
);

// Each block as type, attributes and text (bold in *stars*), its id after "@" for the blocks the
// fixture made, its children in brackets.
type Block = ReturnType<typeof rootBlocks>[number];
const tree = (bs: readonly Block[]): string => bs.map((b) => {
  const body = b.inline.map((i) => i.kind !== "text" ? `{${i.kind}}` : i.attrs["bold"] ? `*${i.text}*` : i.text).join("");
  const attrs = Object.entries(b.attrs ?? {}).map(([k, v]) => `[${k}=${String(v)}]`).join("");
  return `${b.blockType}${attrs}:${body}${b.id.peer.length === 2 ? `@${b.id.peer}` : ""}${b.children.length ? ` [${tree(b.children)}]` : ""}`;
}).join(" | ");
const blocks = (d: Doc): string => tree(rootBlocks(project(d)));

// Pastes over [lo, hi), then, given `typeAt`, types "X" there.
const paste = (start: Doc, lo: number, hi: number, html: string, plain: string, typeAt?: number) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const before = blocks(h.getDoc());
  probe(h).debugWriteSelection({ lo, hi });
  const input = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(input, "dataTransfer", { value: { getData: (t: string) => t === "text/html" ? html : t === "text/plain" ? plain : "" } });
  root.dispatchEvent(input);
  if (typeAt !== undefined) {
    probe(h).debugWriteSelection({ lo: typeAt, hi: typeAt });
    root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
  }
  const after = blocks(h.getDoc());
  const caret = h.selectionOffsets();
  h.undo();
  const undone = blocks(h.getDoc()) === before;
  h.destroy();
  root.remove();
  return { after, caret, undone };
};

// Two paragraphs: one alone joins the line as text (Julian 2026-12-23, 'Join one paragraph').
const P = "<p>P</p><p>Q</p>";
const PQ = "P\nQ";
const TAIL = "paragraph:{island}@pf | paragraph:The end.@pe | paragraph:@pz";

test("at the start of a line, the pasted block goes before it, and the line keeps its id", () => {
  expect(paste(page(), 1, 1, P, PQ)).toEqual({ after: `paragraph:P | paragraph:Q | paragraph:Before@p0 | ${TAIL}`, caret: { from: 4, to: 4 }, undone: true });
});

test("two paragraphs at the start of a line go before it", () => {
  expect(paste(page(), 1, 1, "<p>A</p><p>B</p>", "A\nB").after).toBe(`paragraph:A | paragraph:B | paragraph:Before@p0 | ${TAIL}`);
});

test("a heading at the start of a line goes before it", () => {
  expect(paste(page(), 1, 1, "<h2>H</h2>", "H").after).toBe(`heading-2:H | paragraph:Before@p0 | ${TAIL}`);
});

test("a code block keeps its language when a paragraph is pasted at its start", () => {
  expect(paste(code(), 1, 1, P, PQ).after).toBe("paragraph:P | paragraph:Q | code[lang=js]:let x@c0 | paragraph:y@py");
});

test("over a whole line, the paste replaces it", () => {
  expect(paste(page(), 1, 7, P, PQ)).toEqual({ after: `paragraph:P | paragraph:Q | ${TAIL}`, caret: { from: 4, to: 4 }, undone: true });
});

test("over a selected island alone on its line, the paste replaces the line", () => {
  expect(paste(page(), 8, 9, P, PQ)).toEqual({ after: "paragraph:Before@p0 | paragraph:P | paragraph:Q | paragraph:The end.@pe | paragraph:@pz", caret: { from: 11, to: 11 }, undone: true });
});

test("over the start of a line, the paste goes before what is left of it", () => {
  expect(paste(page(), 1, 3, P, PQ)).toEqual({ after: `paragraph:P | paragraph:Q | paragraph:fore@p0 | ${TAIL}`, caret: { from: 4, to: 4 }, undone: true });
});

test("over a range from a line's start into a later line, the first line is replaced and the rest keeps the later line's type", () => {
  // "Before", the figure's line and "The" go; " end." stays a paragraph, in a block of its own.
  expect(paste(page(), 1, 13, P, PQ)).toEqual({ after: "paragraph:P | paragraph:Q | paragraph: end. | paragraph:@pz", caret: { from: 4, to: 4 }, undone: true });
  expect(paste(paraThenHeading(), 1, 5, P, PQ).after).toBe("paragraph:P | paragraph:Q | heading:tle");
  expect(paste(code(), 1, 7, P, PQ).after).toBe("paragraph:P | paragraph:Q | paragraph:y");
});

test("loose text ahead of the pasted blocks gets a block of its own, not the line before's", () => {
  // At the start of "The end.", the line before is the figure's.
  expect(paste(page(), 10, 10, "x<p>P</p>", "x\nP").after)
    .toBe("paragraph:Before@p0 | paragraph:{island}@pf | paragraph:x | paragraph:P | paragraph:The end.@pe | paragraph:@pz");
});

test("in a blockquote, the paste goes before its first paragraph, or replaces it", () => {
  expect(paste(quote(), 2, 2, P, PQ).after).toBe("blockquote:@bq [paragraph:P | paragraph:Q | paragraph:quoted@qp] | paragraph:after@pa");
  expect(paste(quote(), 2, 8, P, PQ).after).toBe("blockquote:@bq [paragraph:P | paragraph:Q] | paragraph:after@pa");
});

test("a pasted mark stays on the pasted text when the range goes in a splice of its own", () => {
  expect(paste(page(), 1, 13, "<p><b>P</b></p><p>Q</p>", PQ).after).toBe("paragraph:*P* | paragraph:Q | paragraph: end. | paragraph:@pz");
  expect(paste(page(), 1, 3, "<p>Q</p><p><b>P</b></p>", "Q\nP").after).toBe(`paragraph:Q | paragraph:*P* | paragraph:fore@p0 | ${TAIL}`);
  // The bold ends before the line's marker, so text typed at the line's start is plain.
  expect(paste(page(), 1, 3, "<p>Q</p><p><b>P</b></p>", "Q\nP", 5).after).toBe(`paragraph:Q | paragraph:*P* | paragraph:Xfore@p0 | ${TAIL}`);
});

// These hold on main.
test("an empty list item holding a nested list is not replaced", () => {
  // list > item (empty) > list > item "child": a paste in the empty item leaves the nested list under it.
  const nested = doc(
    marker(pid("l0", 0), "list"), marker(pid("i1", 0), "list-item", {}, pid("l0", 0)),
    marker(pid("n0", 0), "list", {}, pid("i1", 0)), marker(pid("i2", 0), "list-item", {}, pid("n0", 0)), text(pid("t", 0), "child"),
  );
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, nested, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  probe(h).debugWriteSelection({ lo: 2, hi: 2 });
  const input = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(input, "dataTransfer", { value: { getData: (t: string) => t === "text/html" ? P : t === "text/plain" ? PQ : "" } });
  root.dispatchEvent(input);
  const after = blocks(h.getDoc());
  h.destroy();
  root.remove();
  expect(after).toBe("list:@l0 [list-item:P@i1 [list:@n0 [list-item:child@i2]] | list-item:Q]");
});

test("in the middle of a line, the paste splits it", () => {
  expect(paste(page(), 4, 4, P, PQ).after).toBe(`paragraph:Bef@p0 | paragraph:P | paragraph:Q | paragraph:ore | ${TAIL}`);
});

test("at the end of a line, the paste goes after it", () => {
  expect(paste(page(), 7, 7, P, PQ).after).toBe(`paragraph:Before@p0 | paragraph:P | paragraph:Q | ${TAIL}`);
});

test("on an empty line, the paste replaces it", () => {
  expect(paste(page(), 19, 19, P, PQ).after).toBe("paragraph:Before@p0 | paragraph:{island}@pf | paragraph:The end.@pe | paragraph:P | paragraph:Q");
});

test("inline HTML at the start of a line joins the line", () => {
  expect(paste(page(), 1, 1, "<b>P</b>", "P").after).toBe(`paragraph:*P*Before@p0 | ${TAIL}`);
});
