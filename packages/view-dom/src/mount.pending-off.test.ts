// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { applyOp, attributesAt, createSchema, defineMark, docAtPath, doc, marker, materialize, pid, spliceAt, text, tx, type Doc } from "@zettel/model";
import { builtinIslandsForTest, figureIsland, kitDefinitions, testSchema } from "@zettel/test-islands";
import { addMark, mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { markAt, toggleMark } from "./commands.js";
import { kit, marks as defaultMarks } from "@zettel/kit";

// Toggling a mark off at a caret inside a run that carries it: the state a command reads says it
// is off, and the text typed next is without it, keeping the run's other marks; toggling again
// turns it back on.

const P = pid("p", 0);
// "aaBBBBcc" in a block of `type`, with BBBB (offsets 3..7) carrying `marks` (a mark with a value as [name, value]).
const marked = (marks: readonly (string | readonly [string, string])[], type = "paragraph"): Doc =>
  marks.reduce((d, mark, i) => applyOp(d, typeof mark === "string" ? addMark(d, 3, 7, mark, pid("m", i), true) : addMark(d, 3, 7, mark[0], pid("m", i), mark[1])),
    doc(marker(P, type), text(pid("p", 1), "aaBBBBcc")));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// The caret at offset `at` of `host`'s text, counted from 1 as document offsets are.
const caret = (at: number, host: Element = root.querySelector('[data-z="p:0"]')!): void => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = at - 1;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (left <= t.data.length) {
      const range = document.createRange();
      range.setStart(t, left);
      range.collapse(true);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      return;
    }
    left -= t.data.length;
  }
  throw new Error("no such offset");
};
const type = (ch: string, at: Element = root): void => {
  at.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: ch, cancelable: true, bubbles: true }));
};
const selectionChange = (): void => { document.dispatchEvent(new Event("selectionchange")); };
// The plain marks at `offset` of `d` (the root document by default), and the link.
const marksAt = (offset: number, d: Doc = handle!.getDoc()): Record<string, unknown> => {
  const a = attributesAt(d, offset);
  return Object.fromEntries(["bold", "italic", "link"].flatMap((m) => a[m] === undefined ? [] : [[m, a[m]]]));
};
const bold = (): boolean => markAt(handle!.state()!, defaultMarks.bold);
const italic = (): boolean => markAt(handle!.state()!, defaultMarks.italic);
const offBold = (): boolean => handle!.run(toggleMark(defaultMarks.bold));

test("inside a bold run: bold off reads off and types plain; on again reads on and types bold", () => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  expect(bold()).toBe(true);
  offBold();
  expect(bold()).toBe(false);
  offBold();
  expect(bold()).toBe(true);
  type("y");
  expect(marksAt(5)).toEqual({ bold: true });
  offBold();
  type("x");
  expect([marksAt(6), bold()]).toEqual([{}, false]);
});

test("inside a bold and italic run: bold off leaves italic armed, and the typed text is italic only", () => {
  handle = mount(root, marked(["bold", "italic"]));
  caret(5);
  offBold();
  expect([bold(), italic()]).toEqual([false, true]);
  type("x");
  expect(marksAt(5)).toEqual({ italic: true });
});

test("at the end of a bold run, where typed text would be bold: bold off reads off and types plain", () => {
  handle = mount(root, marked(["bold"]));
  caret(7);
  expect(bold()).toBe(true);
  offBold();
  expect(bold()).toBe(false);
  type("x");
  expect(marksAt(7)).toEqual({});
  offBold();
  expect(bold()).toBe(true);
});

test("every character of the burst typed after bold off is plain", () => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  offBold();
  type("x");
  type("y");
  type("z");
  expect([materialize(handle.getDoc()), marksAt(5), marksAt(6), marksAt(7), marksAt(8)]).toEqual([" aaBBxyzBBcc", {}, {}, {}, { bold: true }]);
});

test("moving the caret away and back drops the armed state: the typed text is bold again", () => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  offBold();
  caret(2);
  selectionChange();
  caret(5);
  selectionChange();
  expect(bold()).toBe(true);
  type("x");
  expect(marksAt(5)).toEqual({ bold: true });
});

test("one undo takes back the typed character with the mark it was typed without", () => {
  handle = mount(root, marked(["bold"]));
  const before = handle.getDoc();
  caret(5);
  offBold();
  type("x");
  handle.undo();
  expect([materialize(handle.getDoc()), [3, 4, 5, 6].map((o) => marksAt(o))]).toEqual([materialize(before), Array(4).fill({ bold: true })]);
});

// (`setMark` at a caret inside a mark acts on the whole mark around it: see packages/kit/src/link-at-caret.test.ts.)
test("inside a bold link: bold off keeps the link on the typed text; the link itself is not toggled at a caret", () => {
  handle = mount(root, marked(["bold", ["link", "https://example.com"]]));
  caret(5);
  expect(handle.run(toggleMark(defaultMarks.link, "https://example.com"))).toBe(false);
  offBold();
  type("x");
  expect(marksAt(5)).toEqual({ link: "https://example.com" });
});

test("inside a code block's bold run: bold off types plain", () => {
  handle = mount(root, marked(["bold"], "code"));
  caret(5);
  offBold();
  type("x");
  expect(marksAt(5)).toEqual({});
});

test("inside a figure caption's bold run: bold off types plain", () => {
  const FIG = pid("f", 0);
  const caption = applyOp(doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP")), addMark(doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP")), 1, 4, "bold", pid("cb", 0), true));
  handle = mount(root, doc(marker(P, "paragraph"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), caption)), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  const cap = root.querySelector<HTMLElement>('figcaption[data-z-slot="f:0|caption"]')!;
  caret(2, cap);
  offBold();
  type("x", cap);
  const slot = docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]);
  expect([materialize(slot), marksAt(1, slot), marksAt(2, slot), marksAt(3, slot)]).toEqual([" CxAP", { bold: true }, {}, { bold: true }]);
});

// "aaBBBBcc" with BBBB bold, then a figure whose caption "CAP" is all bold, in one paragraph.
const FIG = pid("f", 0);
const withFigure = (): MountHandle => {
  const plain = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"));
  const caption = applyOp(plain, addMark(plain, 1, 4, "bold", pid("cb", 0), true));
  const base = doc(marker(P, "paragraph"), text(pid("p", 1), "aaBBBBcc"), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), caption));
  return mount(root, applyOp(base, addMark(base, 3, 7, "bold", pid("m", 0), true)), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
};
const figcaption = (): HTMLElement => root.querySelector<HTMLElement>('figcaption[data-z-slot="f:0|caption"]')!;
const caption = (): Doc => docAtPath(handle!.getDoc(), [{ islandId: FIG, slotId: "caption" }]);

test("bold off in the root, a trip into a figure caption and back: the armed state is dropped and the typed text is bold", () => {
  handle = withFigure();
  caret(5);
  offBold();
  caret(2, figcaption());
  selectionChange();
  caret(5);
  selectionChange();
  expect(bold()).toBe(true);
  type("x");
  expect(marksAt(5)).toEqual({ bold: true });
});

test("bold off in a figure caption, a trip into the root and back: the armed state is dropped and the typed text is bold", () => {
  handle = withFigure();
  caret(2, figcaption());
  offBold();
  caret(5);
  selectionChange();
  caret(2, figcaption());
  selectionChange();
  expect(bold()).toBe(true);
  type("x", figcaption());
  expect(marksAt(2, caption())).toEqual({ bold: true });
});

// Arms italic inside the bold run at offset 5, moves the selection with `move` and back with
// `back`, neither firing selectionchange.
const armedThenMoved = (move: () => void, back: () => void): void => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  handle.run(toggleMark(defaultMarks.italic));
  expect([bold(), italic()]).toEqual([true, true]);
  move();
  expect([bold(), italic()]).toEqual([false, false]);
  back();
  expect([bold(), italic()]).toEqual([true, false]);
  type("x");
  expect(marksAt(5)).toEqual({ bold: true });
};

test("handle.select away from where italic was armed drops it", () => {
  armedThenMoved(() => handle!.select({ anchor: { block: P, offset: 1 } }), () => handle!.select({ anchor: { block: P, offset: 4 } }));
});

test("a command's selection away from where italic was armed drops it", () => {
  armedThenMoved(() => handle!.run(() => ({ selection: { anchor: { block: P, offset: 1 } } })), () => handle!.run(() => ({ selection: { anchor: { block: P, offset: 4 } } })));
});

test("a command that moves the caret and arms in one edit is not supported: an edit with a selection arms nothing", () => {
  handle = mount(root, marked(["bold"]));
  caret(2);
  handle.run(() => ({ selection: { anchor: { block: P, offset: 4 } }, nextMarks: new Set<string>() }));
  expect(bold()).toBe(true);
});

test("a remote insert before the caret moves it off where bold was toggled off: the armed state is dropped", () => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  offBold();
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 10), "XY")])));
  expect(bold()).toBe(true);
  type("x");
  expect([materialize(handle.getDoc()), marksAt(7)]).toEqual([" aXYaBBxBBcc", { bold: true }]);
});

test("a remote insert after the caret leaves it where bold was toggled off: the armed state stays", () => {
  handle = mount(root, marked(["bold"]));
  caret(5);
  offBold();
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(d, 8, 0, [text(pid("peer", 10), "XY")])));
  expect(bold()).toBe(false);
  type("x");
  expect(marksAt(5)).toEqual({});
});

test("nextMarks is the whole set the typed text carries: a host arming bold inside italic suggested text types bold only", () => {
  // `suggest-insert` declared as the kit declared it before it moved to @zettel/review: no value, not expanding.
  const schema = createSchema({ name: "zettel", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineMark("suggest-insert", { expands: false })] });
  handle = mount(root, marked(["italic", "suggest-insert"]), { schema });
  caret(5);
  handle.run(() => ({ nextMarks: new Set(["bold"]) }));
  type("x");
  const a = attributesAt(handle.getDoc(), 5);
  expect([a["bold"], a["italic"], a["suggest-insert"], attributesAt(handle.getDoc(), 6)["suggest-insert"]]).toEqual([true, undefined, undefined, true]);
});
