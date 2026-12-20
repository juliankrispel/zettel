// @vitest-environment jsdom
// A selection addressed to the editor's own element by child index places as the same selection
// addressed to text (Julian 2026-12-20, 'The point reader'). Measured in the kitchen sink: Firefox's
// Cmd+A selects (editor, 0)..(editor, its child count), and its beforeinput names the same range;
// neither placed, so typing and Backspace after a select-all were refused and nothing changed.
// Through group elements too: the point is above every block, and a block is found below it.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Run } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();

// Five paragraphs, the selection made by `select`, then one beforeinput; the blocks' text after.
const edit = (groups: boolean, select: (root: HTMLElement) => void, inputType: string): { blocks: (string | null)[]; skips: string[] } => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const skips: string[] = [];
  const handle = mount(root, doc(...paragraphs(5)), { ...(groups ? { groups: { size: 2 } } : {}), onSkip: (s) => { skips.push(s.code); } });
  select(root);
  root.querySelector("[data-z]")!.dispatchEvent(new InputEvent("beforeinput", { inputType, data: inputType === "insertText" ? "Q" : null, cancelable: true, bubbles: true }));
  const blocks = [...root.querySelectorAll("[data-z]")].map((el) => el.textContent);
  handle.destroy();
  root.remove();
  return { blocks, skips };
};

const onHost = (root: HTMLElement): void => window.getSelection()!.selectAllChildren(root);
const onText = (root: HTMLElement): void => {
  const texts = [...root.querySelectorAll("[data-z]")].map((el) => el.firstChild!);
  const last = texts.at(-1)!;
  window.getSelection()!.setBaseAndExtent(texts[0]!, 0, last, last.textContent!.length);
};

for (const groups of [false, true]) for (const inputType of ["insertText", "deleteContentBackward"]) {
  test.fails(`${groups ? "grouped, " : ""}${inputType} over a select-all addressed to the editor element does what it does over the same text`, () => {
    const host = edit(groups, onHost, inputType), byText = edit(groups, onText, inputType);
    expect(byText.blocks).toEqual([inputType === "insertText" ? "Q" : ""]);
    expect(host).toEqual(byText);
  });
}
