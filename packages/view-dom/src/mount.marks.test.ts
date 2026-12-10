// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, materialize, attributesAt } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { carriedMarks, mount } from "@zettel/test-islands/bound";

// Format-toggle input (Ctrl/Cmd+B/I via formatBold/formatItalic
// beforeinput + keydown, exactly-once) -- mark add/remove keyed off whether
// the selected range is currently ENTIRELY that mark. Mirrors
// mount.undo.test.ts's real-dispatched-event convention throughout.
const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// Selects the text node inside the mounted <p> from charOffset `from` to
// `to` (a real, non-collapsed DOM Selection when from !== to).
const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, from);
  range.setEnd(textNode, to);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireFormatBeforeInput = (
  inputType: "formatBold" | "formatItalic" | "formatUnderline" | "formatStrikeThrough",
): void => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireFormatKeydown = (
  key: "b" | "i" | "u" | "x",
  opts?: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean },
): void => {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: opts?.metaKey ?? true,
    ctrlKey: opts?.ctrlKey ?? false,
    shiftKey: opts?.shiftKey ?? false,
    cancelable: true,
    bubbles: true,
  });
  root.dispatchEvent(event);
};

test("formatBold over a range: attributesAt is bold, DOM has <strong>, selection stays the range", () => {
  handle = mount(root, oneBlockDoc("hello"));
  // " hello" (leading marker char at model offset 0) -- select "hello" -> model [1,6)
  selectRange(0, 5);
  fireFormatBeforeInput("formatBold");

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["bold"]).toBe(true);
  expect(attributesAt(d, 5)["bold"]).toBe(true);

  const strong = root.querySelector("strong");
  expect(strong).not.toBeNull();
  expect(strong?.textContent).toBe("hello");

  const sel = window.getSelection()!;
  expect(sel.rangeCount).toBe(1);
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(false); // must stay a RANGE, not collapse to a caret
});

test("formatBold dispatched again over the now-fully-bold range removes bold", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  fireFormatBeforeInput("formatBold");
  expect(root.querySelector("strong")).not.toBeNull();

  // Two SEPARATE user gestures, not two signals of the same one -- flush the
  // microtask queue between them so the exactly-once `handled` guard (cleared
  // via queueMicrotask, by design: see mount.ts) has actually reset, exactly
  // as it would between two real, separately-dispatched browser gestures
  // (mirrors mount.undo.test.ts's "Cmd+Shift+Z redoes" test).
  await Promise.resolve();

  // Re-select the (now bold-wrapped) text -- entire range is bold, so this
  // second toggle must REMOVE the mark.
  const strong = root.querySelector("strong")!;
  const textNode = strong.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  fireFormatBeforeInput("formatBold");

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["bold"]).toBeUndefined();
  expect(root.querySelector("strong")).toBeNull();
});

test("Ctrl+I keydown toggles italic over a range", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  fireFormatKeydown("i", { ctrlKey: true, metaKey: false });

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["italic"]).toBe(true);
  expect(root.querySelector("em")).not.toBeNull();
});

test("Ctrl+U keydown toggles underline over a range", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  fireFormatKeydown("u", { ctrlKey: true, metaKey: false });

  expect(attributesAt(handle.getDoc(), 1)["underline"]).toBe(true);
  expect(root.querySelector("u")?.textContent).toBe("hello");
});

test("exactly-once: Cmd+Shift+X plus formatStrikeThrough applies one strikethrough undo unit", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  fireFormatKeydown("x", { shiftKey: true });
  fireFormatBeforeInput("formatStrikeThrough");

  expect(attributesAt(handle.getDoc(), 1)["strikethrough"]).toBe(true);
  expect(root.querySelector("s")?.textContent).toBe("hello");

  handle.undo();
  expect(attributesAt(handle.getDoc(), 1)["strikethrough"]).toBeUndefined();
  expect(root.querySelector("s")).toBeNull();
  const afterOneUndo = materialize(handle.getDoc());
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(afterOneUndo);
});

test("exactly-once: a formatBold beforeinput AND a Cmd+B keydown for the SAME gesture only apply ONE mark op", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);

  // Simulate a real browser's double signal for one Cmd+B gesture: keydown
  // fires first (synchronously handled), then the browser's own beforeinput
  // formatBold for the same keypress -- both dispatched before any microtask
  // runs, exactly like a real synchronous event dispatch.
  fireFormatKeydown("b");
  fireFormatBeforeInput("formatBold");

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["bold"]).toBe(true);

  // Exactly one mark op happened: a SINGLE undo() fully reverts it (if both
  // signals had applied a mark op, one add + one remove would cancel out
  // in-doc but leave TWO history units -- undo() once would only pop the
  // second, leaving the mark still on).
  handle.undo();
  const d2 = handle.getDoc();
  expect(attributesAt(d2, 1)["bold"]).toBeUndefined();
  // A second undo must have nothing left of this gesture to undo (proves
  // there was only ONE unit, not two).
  const before = materialize(handle.getDoc());
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
});

test("collapsed selection + formatBold stores a pending mark -- not a bail, doc unchanged (M3.2b pending-format)", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2); // collapsed
  const before = materialize(handle.getDoc());
  fireFormatBeforeInput("formatBold");

  // A collapsed format gesture sets a transient, view-only
  // pending mark (see mount.pending.test.ts) -- the gesture is "handled"
  // (preventDefault, no bailed() increment), but the Doc itself is untouched.
  expect(probe(handle).bailed()).toBe(0);
  expect(carriedMarks(handle.state())).toEqual({ bold: true });
  expect(materialize(handle.getDoc())).toBe(before);
});

test("format op is its own undo unit -- does not merge with a preceding typing burst", () => {
  handle = mount(root, oneBlockDoc(""));
  const mkInsert = (charOffset: number, data: string): void => {
    const p = root.querySelector("p")!;
    const textNode = p.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, charOffset);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
    root.dispatchEvent(event);
  };
  mkInsert(0, "a");
  mkInsert(1, "b");
  expect(materialize(handle.getDoc())).toBe(" ab");

  selectRange(0, 2);
  fireFormatBeforeInput("formatBold");
  expect(attributesAt(handle.getDoc(), 1)["bold"]).toBe(true);

  // Undoing once should only remove the bold mark, not the typed text --
  // proof the format op got its OWN undo unit, not a continuation of the
  // typing burst.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" ab");
  expect(attributesAt(handle.getDoc(), 1)["bold"]).toBeUndefined();
});
