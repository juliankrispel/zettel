// @vitest-environment jsdom
// A selection addressed to the editor's own element by child index places as the same selection
// addressed to text (Julian 2026-12-20, 'The point reader'). Measured in the kitchen sink: Firefox's
// Cmd+A selects (editor, 0)..(editor, its child count), and its beforeinput names the same range;
// neither placed, so typing and Backspace after a select-all were refused and nothing changed.
// Through group elements too: the point is above every block, and a block is found below it.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc, type Run } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();
// A paragraph, then a list whose item holds a nested list: the document ends inside a container.
const L = pid("l", 0), A = pid("i", 0), L2 = pid("l", 1);
const endsInList = (): Doc => doc(...paragraphs(1), marker(L, "list"), marker(A, "list-item", {}, L), text(pid("i", 1), "ab"), marker(L2, "list", {}, A), marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"));

// The editor (inside `outer`) on `d`, the selection made by `select`, then one beforeinput; the
// blocks' text after, and what was skipped.
const edit = (d: Doc, groups: boolean, select: (root: HTMLElement) => void, inputType: string): { blocks: (string | null)[]; skips: string[] } => {
  const outer = document.body.appendChild(document.createElement("div"));
  const root = outer.appendChild(document.createElement("div"));
  const skips: string[] = [];
  const handle = mount(root, d, { ...(groups ? { groups: { size: 2 } } : {}), onSkip: (s) => { skips.push(s.code); } });
  select(root);
  // Firefox's target range is the selection's own range, so it names the same nodes.
  const e = new InputEvent("beforeinput", { inputType, data: inputType === "insertText" ? "Q" : null, cancelable: true, bubbles: true });
  const range = window.getSelection()!.getRangeAt(0);
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset, collapsed: range.collapsed }] });
  root.querySelector("[data-z]")!.dispatchEvent(e);
  const blocks = [...root.querySelectorAll("[data-z]")].map((el) => el.textContent);
  handle.destroy();
  outer.remove();
  return { blocks, skips };
};

const onHost = (root: HTMLElement): void => window.getSelection()!.selectAllChildren(root);
const onText = (root: HTMLElement): void => {
  const texts = [...root.querySelectorAll("[data-z]")].map((el) => el.firstChild!).filter((n) => n.nodeType === Node.TEXT_NODE);
  const last = texts.at(-1)!;
  window.getSelection()!.setBaseAndExtent(texts[0]!, 0, last, last.textContent!.length);
};

for (const groups of [false, true]) for (const inputType of ["insertText", "deleteContentBackward", "deleteByCut"]) {
  test(`${groups ? "grouped, " : ""}${inputType} over a select-all addressed to the editor element does what it does over the same text`, () => {
    const host = edit(doc(...paragraphs(5)), groups, onHost, inputType), byText = edit(doc(...paragraphs(5)), groups, onText, inputType);
    expect(byText.blocks).toEqual([inputType === "insertText" ? "Q" : ""]);
    expect(host).toEqual(byText);
  });
}

test("a select-all addressed to the editor element ends where the last nested list item's text ends", () => {
  const host = edit(endsInList(), false, onHost, "insertText"), byText = edit(endsInList(), false, onText, "insertText");
  expect(byText.skips).toEqual([]);
  expect(host).toEqual(byText);
});

test("a selection on an element holding the editor is still refused", () => {
  const got = edit(doc(...paragraphs(2)), false, (root) => window.getSelection()!.selectAllChildren(root.parentElement!), "insertText");
  expect(got).toEqual({ blocks: ["p0", "p1"], skips: ["unsupported-input"] });
});
