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

// Each block as type, attributes and text, its id after "@" for the blocks the fixture made.
const blocks = (d: Doc): string => rootBlocks(project(d)).map((b) => {
  const body = b.inline.map((i) => i.kind === "text" ? i.text : `{${i.kind}}`).join("");
  const attrs = Object.entries(b.attrs ?? {}).map(([k, v]) => `[${k}=${String(v)}]`).join("");
  return `${b.blockType}${attrs}:${body}${b.id.peer.length === 2 ? `@${b.id.peer}` : ""}`;
}).join(" | ");

const paste = (start: Doc, lo: number, hi: number, html: string, plain: string) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const before = blocks(h.getDoc());
  probe(h).debugWriteSelection({ lo, hi });
  const input = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(input, "dataTransfer", { value: { getData: (t: string) => t === "text/html" ? html : t === "text/plain" ? plain : "" } });
  root.dispatchEvent(input);
  const after = blocks(h.getDoc());
  const caret = h.selectionOffsets();
  h.undo();
  const undone = blocks(h.getDoc()) === before;
  h.destroy();
  root.remove();
  return { after, caret, undone };
};

const P = "<p>P</p>";
const TAIL = "paragraph:{island}@pf | paragraph:The end.@pe | paragraph:@pz";

test.fails("at the start of a line, the pasted block goes before it, and the line keeps its id", () => {
  expect(paste(page(), 1, 1, P, "P")).toEqual({ after: `paragraph:P | paragraph:Before@p0 | ${TAIL}`, caret: { from: 2, to: 2 }, undone: true });
});

test.fails("two paragraphs at the start of a line go before it", () => {
  expect(paste(page(), 1, 1, "<p>A</p><p>B</p>", "A\nB").after).toBe(`paragraph:A | paragraph:B | paragraph:Before@p0 | ${TAIL}`);
});

test.fails("a heading at the start of a line goes before it", () => {
  expect(paste(page(), 1, 1, "<h2>H</h2>", "H").after).toBe(`heading-2:H | paragraph:Before@p0 | ${TAIL}`);
});

test.fails("a code block keeps its language when a paragraph is pasted at its start", () => {
  expect(paste(code(), 1, 1, P, "P").after).toBe("paragraph:P | code[lang=js]:let x@c0 | paragraph:y@py");
});

test.fails("over a whole line, the paste replaces it", () => {
  expect(paste(page(), 1, 7, P, "P")).toEqual({ after: `paragraph:P | ${TAIL}`, caret: { from: 2, to: 2 }, undone: true });
});

test.fails("over a selected island alone on its line, the paste replaces the line", () => {
  expect(paste(page(), 8, 9, P, "P")).toEqual({ after: "paragraph:Before@p0 | paragraph:P | paragraph:The end.@pe | paragraph:@pz", caret: { from: 9, to: 9 }, undone: true });
});

test.fails("over a range from a line's start into a later line, the paste goes before what is left", () => {
  // "Before", the figure's line and "The" go; the first line keeps " end.".
  expect(paste(page(), 1, 13, P, "P").after).toBe("paragraph:P | paragraph: end.@p0 | paragraph:@pz");
});

// These hold on main.
test("in the middle of a line, the paste splits it", () => {
  expect(paste(page(), 4, 4, P, "P").after).toBe(`paragraph:Bef@p0 | paragraph:P | paragraph:ore | ${TAIL}`);
});

test("at the end of a line, the paste goes after it", () => {
  expect(paste(page(), 7, 7, P, "P").after).toBe(`paragraph:Before@p0 | paragraph:P | ${TAIL}`);
});

test("on an empty line, the paste replaces it", () => {
  expect(paste(page(), 19, 19, P, "P").after).toBe("paragraph:Before@p0 | paragraph:{island}@pf | paragraph:The end.@pe | paragraph:P");
});

test("inline HTML at the start of a line joins the line", () => {
  expect(paste(page(), 1, 1, "<b>P</b>", "P").after).toBe(`paragraph:PBefore@p0 | ${TAIL}`);
});
