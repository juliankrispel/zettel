// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  doc,
  marker,
  pid,
  positionCount,
  text,
  type Doc,
  type Run,
} from "@zettel/model";
import {
  cellKey,
  figureIsland,
  registerBuiltinIslandsForTest,
  tableIsland,
} from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";

interface VoidCase {
  readonly name: string;
  readonly selector: string;
  run(): Run;
}

const cases: readonly VoidCase[] = [
  {
    name: "figure",
    selector: "figure[data-z-island]",
    run: () => figureIsland(
      pid("figure", 0),
      doc(marker(pid("media-marker", 0), "paragraph"), text(pid("media-text", 0), "image")),
      doc(marker(pid("caption-marker", 0), "paragraph")),
    ),
  },
  {
    name: "table",
    selector: "table[data-z-island]",
    run: () => {
      const row = pid("row", 0);
      const column = pid("column", 0);
      return tableIsland(pid("table", 0), [row], [column], {
        [cellKey(row, column)]: doc(marker(pid("cell-marker", 0), "paragraph"), text(pid("cell-text", 0), "cell")),
      });
    },
  },
];

const voidThenBlock = (voidRun: Run, blockText = ""): Doc => doc(
  marker(pid("before", 0), "paragraph"),
  voidRun,
  marker(pid("after", 0), "paragraph"),
  ...(blockText === "" ? [] : [text(pid("after-text", 0), blockText)]),
);

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  registerBuiltinIslandsForTest();
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const placeCaretAtStart = (block: Element): void => {
  const range = document.createRange();
  range.setStart(block, 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

const fireBackspaceKey = (): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  return event;
};

const fireBrowserBackspaceTargeting = (target: HTMLElement): InputEvent => {
  const targetRange = document.createRange();
  targetRange.selectNode(target);
  const event = new InputEvent("beforeinput", {
    inputType: "deleteContentBackward",
    cancelable: true,
    bubbles: true,
  });
  Object.defineProperty(event, "getTargetRanges", { value: () => [targetRange] });
  root.dispatchEvent(event);
  return event;
};

test.each(cases)(
  "Backspace in an empty block after a $name deletes that block and selects the surviving void",
  ({ run, selector }) => {
    handle = mount(root, voidThenBlock(run()));
    const voidEl = root.querySelector<HTMLElement>(selector)!;
    const emptyBlock = root.querySelectorAll<HTMLElement>(":scope > p")[1]!;
    placeCaretAtStart(emptyBlock);
    expect(emptyBlock.textContent).toBe("");
    expect(handle.selectionOffsets()).toEqual({ from: 3, to: 3 });
    expect([...handle.getDoc().store.runs()].filter((candidate) => !candidate.deleted).map((candidate) => candidate.kind))
      .toEqual(["marker", "island", "marker"]);

    const keydown = fireBackspaceKey();
    const beforeinput = fireBrowserBackspaceTargeting(voidEl);

    const survivingVoid = root.querySelector<HTMLElement>(selector)!;
    expect(survivingVoid).not.toBeNull();
    expect(root.querySelectorAll(":scope > p")).toHaveLength(1);
    expect(positionCount(handle.getDoc())).toBe(2);
    expect(keydown.defaultPrevented).toBe(true);
    expect(beforeinput.defaultPrevented).toBe(true);
    expect(handle.selectionOffsets()).toEqual({ from: 1, to: 2 });
    const selected = window.getSelection()!.getRangeAt(0);
    expect(selected.startContainer.childNodes[selected.startOffset]).toBe(survivingVoid);
    expect(selected.endOffset).toBe(selected.startOffset + 1);

    handle.undo();
    expect(positionCount(handle.getDoc())).toBe(3);
    expect(root.querySelectorAll(":scope > p")).toHaveLength(2);
    expect(handle.selectionOffsets()).toEqual({ from: 3, to: 3 });

    handle.redo();
    expect(positionCount(handle.getDoc())).toBe(2);
    expect(root.querySelector<HTMLElement>(selector)).not.toBeNull();
    expect(handle.selectionOffsets()).toEqual({ from: 1, to: 2 });

    const secondBackspace = fireBackspaceKey();
    expect(secondBackspace.defaultPrevented).toBe(true);
    expect(root.querySelector(selector)).toBeNull();
    expect(positionCount(handle.getDoc())).toBe(1);
  },
);

test.each(cases)(
  "Backspace at the start of a non-empty block after a $name remains an ordinary browser deletion",
  ({ run }) => {
    handle = mount(root, voidThenBlock(run(), "keep me"));
    const block = root.querySelectorAll<HTMLElement>(":scope > p")[1]!;
    placeCaretAtStart(block);

    expect(fireBackspaceKey().defaultPrevented).toBe(false);
    expect(positionCount(handle.getDoc())).toBe(10);
  },
);

test("Backspace preserves the first empty paragraph instead of letting WebKit remove its caret host", () => {
  const initial = doc(marker(pid("empty", 0), "paragraph"));
  handle = mount(root, initial);
  const paragraph = root.querySelector("p")!;
  placeCaretAtStart(paragraph);
  for (let i = 0; i < 4; i++) expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect(root.querySelector("p")).toBe(paragraph);
});
