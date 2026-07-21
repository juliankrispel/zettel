// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Task 1 (m3.2b-pending-format): pending STATE + activeMarks() reflection only
// -- NO typing-consumption yet (that's Task 2). A collapsed Ctrl+B/I (keyboard
// OR the programmatic toggleMark) must store a transient, view-side pending
// mark instead of bailing, and activeMarks() must reflect it for the collapsed
// case -- while the Doc itself stays completely untouched (Doc-purity: pending
// marks are NEVER committed until a character is actually typed, a later
// task). Mirrors mount.api.test.ts's mount + selectRange/caret harness.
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

// Resolves a character offset (within the <p>'s full text content, counting
// across whatever mark-wrapper elements -- <strong>/<em>/<a> -- currently
// split it up) to a {node, offset} DOM point.
const domPointAt = (p: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const text = node as unknown as Text;
    const len = text.data.length;
    if (remaining <= len) return { node: text, offset: remaining };
    remaining -= len;
    last = text;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected the <p> to have a text child");
};

// Selects the range spanning charOffset `from` to `to` inside the mounted
// <p> -- collapsed (a caret) when from === to, a real DOM Selection range
// otherwise. Walks text nodes so it works whether or not the span is
// currently wrapped in a mark element.
const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const start = domPointAt(p, from);
  const end = domPointAt(p, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireFormatKeydown = (key: "b" | "i"): void => {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    metaKey: false,
    cancelable: true,
    bubbles: true,
  });
  root.dispatchEvent(event);
};

const fireFormatBeforeInput = (inputType: "formatBold" | "formatItalic"): void => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// --- collapsed Ctrl+B/I stores a pending mark ---

test("collapsed Ctrl+B stores a pending bold mark: activeMarks() reflects it, doc is unchanged", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2); // collapsed caret, plain text
  const before = handle.getDoc();
  const beforeMaterialized = materialize(before);

  fireFormatKeydown("b");

  expect(handle.activeMarks()).toEqual({ bold: true });
  // Doc-purity: pending is view-only -- getDoc() must be the SAME reference
  // (no apply() ran at all), and materializing it must be unchanged.
  expect(handle.getDoc()).toBe(before);
  expect(materialize(handle.getDoc())).toBe(beforeMaterialized);
});

test("pressing collapsed Ctrl+B again clears the pending mark", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  fireFormatKeydown("b");
  expect(handle.activeMarks()).toEqual({ bold: true });

  await Promise.resolve(); // separate gesture -- let the exactly-once guard clear
  selectRange(2, 2);
  fireFormatKeydown("b");

  expect(handle.activeMarks()).toEqual({});
});

test("init-from-caret: caret inside an existing bold run, collapsed Ctrl+B toggles it OFF", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.toggleMark("bold"); // real (non-collapsed) toggle -- bolds the whole word in the Doc
  expect(root.querySelector("strong")).not.toBeNull();

  selectRange(2, 2); // collapsed, inside the bold run
  fireFormatKeydown("b");

  expect(handle.activeMarks()).toEqual({});
});

test("both marks: collapsed Ctrl+B then collapsed Ctrl+I -> activeMarks() reports both", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  fireFormatKeydown("b");
  expect(handle.activeMarks()).toEqual({ bold: true });

  await Promise.resolve();
  selectRange(2, 2);
  fireFormatKeydown("i");

  expect(handle.activeMarks()).toEqual({ bold: true, italic: true });
});

// Post-review regression (exactly-once guard for the COLLAPSED path): on a
// real browser, ONE Ctrl+B keypress over a collapsed caret fires BOTH a
// keydown (-> onKeyDown -> tryFormat) AND a browser-synthesized formatBold
// beforeinput (-> onInput -> tryFormat) for that SAME gesture -- exactly the
// dual-signal mount.marks.test.ts's "exactly-once" test exercises for the
// non-collapsed path. Without routing the collapsed branch through the same
// `handled` guard, setPendingToggle would run twice for one gesture --
// toggling the pending mark on, then immediately back off -- a silent net
// no-op. Both signals are dispatched SYNCHRONOUSLY (no await between them),
// simulating one real gesture's dual signal within a single tick.
test("exactly-once: a collapsed Ctrl+B keydown AND its formatBold beforeinput (one gesture) toggle the pending mark only ONCE", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2); // collapsed caret

  fireFormatKeydown("b");
  fireFormatBeforeInput("formatBold");

  // A single toggle took effect -- NOT the double-toggle no-op ({}).
  expect(handle.activeMarks()).toEqual({ bold: true });
});

test("programmatic parity: toggleMark('bold') with a collapsed selection sets pending identically to the keydown", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  const before = handle.getDoc();

  handle.toggleMark("bold");

  expect(handle.activeMarks()).toEqual({ bold: true });
  expect(handle.getDoc()).toBe(before); // no doc mutation from a collapsed toggleMark either
});
