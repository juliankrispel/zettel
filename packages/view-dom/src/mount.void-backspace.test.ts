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
  builtinIslandsForTest,
  cellKey,
  figureIsland,
  tableIsland,
  testSchema,
} from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { keymap } from "./commands.js";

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
    handle = mount(root, voidThenBlock(run()), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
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
    handle = mount(root, voidThenBlock(run(), "keep me"), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
    const block = root.querySelectorAll<HTMLElement>(":scope > p")[1]!;
    placeCaretAtStart(block);

    expect(fireBackspaceKey().defaultPrevented).toBe(false);
    expect(positionCount(handle.getDoc())).toBe(10);
  },
);

// ── Which comes first in an empty block just after a figure: selecting it, or a bound command ──

const figure = (): Run => cases[0]!.run();
const live = (d: Doc): string[] => [...d.store.runs()].filter((r) => !r.deleted).map((r) => r.kind === "marker" ? r.markerType : r.kind);
const withIslands = { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema };

test("an empty paragraph after a details whose last paragraph ends in a figure: Backspace selects the figure, the default join after a details is not asked", () => {
  // details 0, "S" 1, paragraph 2, figure 3, empty paragraph 4.
  const D = pid("d", 0);
  handle = mount(root, doc(marker(D, "details"), text(pid("s", 0), "S"), marker(pid("p", 0), "paragraph", {}, D), figure(), marker(pid("e", 0), "paragraph")), withIslands);
  placeCaretAtStart(root.querySelector<HTMLElement>(":scope > p")!);
  expect(handle.selectionOffsets()).toEqual({ from: 5, to: 5 });
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect([live(handle.getDoc()), handle.selectionOffsets()]).toEqual([["details", "text", "paragraph", "island"], { from: 3, to: 4 }]);
});

test("Shift+Backspace in that empty paragraph selects the figure too; a paragraph with text there is not joined into the details, its keydown left to the editor (an island owns its line)", () => {
  const D = pid("d", 0);
  const after = (s: string): Doc => doc(marker(D, "details"), text(pid("s", 0), "S"), marker(pid("p", 0), "paragraph", {}, D), figure(), marker(pid("e", 0), "paragraph"), ...(s === "" ? [] : [text(pid("e", 1), s)]));
  handle = mount(root, after(""), withIslands);
  placeCaretAtStart(root.querySelector<HTMLElement>(":scope > p")!);
  const shifted = new KeyboardEvent("keydown", { key: "Backspace", shiftKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(shifted);
  const selected = [shifted.defaultPrevented, live(handle.getDoc()), handle.selectionOffsets()];
  handle.destroy();
  handle = mount(root, after("x"), withIslands);
  placeCaretAtStart(root.querySelector<HTMLElement>(":scope > p")!);
  const joined = [fireBackspaceKey().defaultPrevented, live(handle.getDoc()), handle.selectionOffsets()];
  expect([selected, joined]).toEqual([
    [true, ["details", "text", "paragraph", "island"], { from: 3, to: 4 }],
    [false, ["details", "text", "paragraph", "island", "paragraph", "text"], { from: 5, to: 5 }],
  ]);
});

test("an empty paragraph after a details whose last paragraph ends in a figure no view draws: Backspace joins it into the details, since there is no figure to select", () => {
  const D = pid("d", 0);
  handle = mount(root, doc(marker(D, "details"), text(pid("s", 0), "S"), marker(pid("p", 0), "paragraph", {}, D), figure(), marker(pid("e", 0), "paragraph")), { views: kit.views, schema: testSchema });
  placeCaretAtStart(root.querySelector<HTMLElement>(":scope > p")!);
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect([live(handle.getDoc()), handle.selectionOffsets()]).toEqual([["details", "text", "paragraph", "island"], { from: 4, to: 4 }]);
});

test("an empty paragraph after a figure, with a host command bound on Backspace: the keymaps come first, so the command is asked and claims, and the figure is not selected", () => {
  let asked = 0;
  handle = mount(root, voidThenBlock(figure()), { ...withIslands, keys: [keymap({ Backspace: [() => { asked++; return {}; }] })] });
  placeCaretAtStart(root.querySelectorAll<HTMLElement>(":scope > p")[1]!);
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect([live(handle.getDoc()), handle.selectionOffsets(), asked]).toEqual([["paragraph", "island", "paragraph"], { from: 3, to: 3 }, 1]);
});

// list 0, item 1, figure 2, empty item 3: the caret on the empty item is 4.
const listAfterFigure = (): Doc => doc(marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), figure(), marker(pid("j", 0), "list-item", {}, pid("l", 0)));

test("an empty list item after an item ending in a figure: Backspace joins it onto that item, the figure is not selected", () => {
  handle = mount(root, listAfterFigure(), withIslands);
  placeCaretAtStart(root.querySelectorAll<HTMLElement>("li")[1]!);
  expect(handle.selectionOffsets()).toEqual({ from: 4, to: 4 });
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect([live(handle.getDoc()), handle.selectionOffsets()]).toEqual([["list", "list-item", "island"], { from: 3, to: 3 }]);
});

test("an empty list item after an item ending in a figure, on a surface with no keys: no command claims, so Backspace selects the figure, as in any other empty block", () => {
  handle = mount(root, listAfterFigure(), { ...withIslands, keys: [] });
  placeCaretAtStart(root.querySelectorAll<HTMLElement>("li")[1]!);
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect([live(handle.getDoc()), handle.selectionOffsets()]).toEqual([["list", "list-item", "island"], { from: 2, to: 3 }]);
});

test("Backspace preserves the first empty paragraph instead of letting WebKit remove its caret host", () => {
  const initial = doc(marker(pid("empty", 0), "paragraph"));
  handle = mount(root, initial);
  const paragraph = root.querySelector("p")!;
  placeCaretAtStart(paragraph);
  for (let i = 0; i < 4; i++) expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect(root.querySelector("p")).toBe(paragraph);
});

// THE CLASS, NOT THE CELL. Guarding only the lone empty PARAGRAPH is not enough, because a
// document can begin with a headline: clear it and the last block left
// is an empty <h1>, which the type check let through. WebKit then removes the element without
// firing `beforeinput` and the document has no block the model owns.
//
// jsdom performs no delete, so this asserts the REFUSAL (defaultPrevented) rather than the
// survival of the element — that is what stops the browser acting. The gesture itself is gated in
// a real WebKit in a host's e2e suite.
test.each([
  ["heading", "heading"],
  ["quote", "blockquote"],
  ["code", "code-block"],
] as const)("Backspace is refused on a lone empty %s, not only on a paragraph", (_name, markerType) => {
  const initial = doc(marker(pid("only", 0), markerType));
  handle = mount(root, initial);
  const block = root.firstElementChild as HTMLElement;
  placeCaretAtStart(block);
  expect(fireBackspaceKey().defaultPrevented).toBe(true);
  expect(root.firstElementChild).toBe(block);
});

// A first-position list item is the ONE cell WebKit reports faithfully, and its Backspace is a
// real structural act (outdent), so the guard excludes it deliberately. That exclusion is NOT
// gated here: a list fixture must be built through the real toggleList/Enter/Tab gestures to be
// MARK-parented (see mount.backspace.test.ts's header, and the list Criticals that taught it), and
// a hand-built one tests a shape the editor never produces. The behaviour is already covered by
// mount.backspace.test.ts and mount.outdent-children.test.ts, which build it properly.
