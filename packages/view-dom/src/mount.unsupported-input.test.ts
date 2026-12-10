// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, materialize, type Skip } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { carriedMarks, mount } from "@zettel/test-islands/bound";

// An inputType this editor does not model must be REFUSED, not declined.
//
// Before this file, `intentOf` returning null meant "let the browser do whatever
// it was going to do" -- no preventDefault. Measured in real Chromium, that is
// not a graceful degradation, it is silent corruption: a drag-drop into the
// editor produced 14 unauthored DOM mutations and text that existed in the DOM
// and nowhere in the model; Shift+Enter appended a "\n\n" the model never heard
// about. Both survive exactly until the next reconcile, which is the worst
// possible failure shape -- it looks like it worked.
//
// The rule now: if we cannot model it, we cancel it. The gesture becomes a
// visible no-op, the DOM cannot diverge from the model, and the refusal is
// REPORTED through the SkipSink rather than inferred from a counter -- the rule
// "what is not correct is continuing without saying so", applied to input.
//
// Deliberately NOT refused (they return earlier and must keep doing so):
// composition/IME, which preventDefault would break outright, and non-cancelable
// events, which cannot be prevented at all.

const paraDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

let root: HTMLElement;
let handle: MountHandle | undefined;
let skips: Skip[];

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  skips = [];
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const caretAtEnd = (): void => {
  const p = root.querySelector("p")!;
  const range = document.createRange();
  range.setStart(p.firstChild!, 5);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const fire = (inputType: string, init: Partial<InputEventInit> = {}): InputEvent => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true, ...init });
  root.dispatchEvent(event);
  return event;
};

// The gestures a real browser can actually deliver here. Each one mutated the DOM
// behind the model's back before this change.
const UNSUPPORTED = [
  "insertFromDrop",       // drag-drop into the editor
  "deleteByDrag",         // the drag SOURCE half of a move
  "insertLineBreak",      // Shift+Enter
  "insertOrderedList",    // browser/context-menu list commands
  "insertUnorderedList",
  "formatIndent",
  "formatOutdent",
  "insertTranspose",      // Ctrl+T on macOS
  "insertHorizontalRule",
  "aTypeInventedInABrowserWeHaveNotSeen", // the open-world case
];

for (const inputType of UNSUPPORTED) {
  test(`${inputType} is refused: preventDefault, no model change, and a reported skip`, () => {
    handle = mount(root, paraDoc(), { onSkip: (s) => skips.push(s) });
    caretAtEnd();

    const event = fire(inputType);

    // THE claim: the browser is not allowed to proceed.
    expect(event.defaultPrevented).toBe(true);
    expect(materialize(handle.getDoc())).toBe(" hello");
    expect(probe(handle).bailed()).toBe(1);
    // Refused, so nothing slipped past -- the counter that was climbing before.
    expect(probe(handle).escapes()).toBe(0);
    // And it SAID so, on a real channel, naming what it could not do.
    expect(skips).toHaveLength(1);
    expect(skips[0]!.code).toBe("unsupported-input");
    expect(skips[0]!.detail).toContain(inputType);
  });
}

for (const [inputType, mark] of [
  ["formatUnderline", "underline"],
  ["formatStrikeThrough", "strikethrough"],
] as const) {
  test(`${inputType} is a supported pending mark, not an unsupported-input refusal`, () => {
    handle = mount(root, paraDoc(), { onSkip: (s) => skips.push(s) });
    caretAtEnd();

    const event = fire(inputType);

    expect(event.defaultPrevented).toBe(true);
    expect(carriedMarks(handle.state())).toEqual({ [mark]: true });
    expect(materialize(handle.getDoc())).toBe(" hello");
    expect(probe(handle).bailed()).toBe(0);
    expect(skips).toEqual([]);
  });
}

test("composition is still NOT prevented -- refusing IME would break it outright", () => {
  handle = mount(root, paraDoc(), { onSkip: (s) => skips.push(s) });
  caretAtEnd();

  for (const inputType of ["insertCompositionText", "deleteCompositionText"]) {
    const event = fire(inputType);
    expect(event.defaultPrevented, inputType).toBe(false);
  }
  // Composition is declined, not refused -- so it is not reported as unsupported
  // either. It is a capability we HAVE and deliberately let the browser drive.
  expect(skips).toHaveLength(0);
});

test("a non-cancelable event is left alone (it cannot be prevented) and reports nothing", () => {
  handle = mount(root, paraDoc(), { onSkip: (s) => skips.push(s) });
  caretAtEnd();

  const event = fire("insertFromDrop", { cancelable: false });

  expect(event.defaultPrevented).toBe(false);
  expect(skips).toHaveLength(0);
  expect(probe(handle).bailed()).toBe(1);
});

test("supported input is unaffected -- the refusal did not swallow real editing", () => {
  handle = mount(root, paraDoc(), { onSkip: (s) => skips.push(s) });
  caretAtEnd();

  fire("insertText", { data: "!" });

  expect(materialize(handle.getDoc())).toBe(" hello!");
  expect(skips).toHaveLength(0);
  expect(probe(handle).bailed()).toBe(0);
});

test("mounting without an onSkip sink still refuses -- reporting is optional, the refusal is not", () => {
  handle = mount(root, paraDoc());
  caretAtEnd();

  const event = fire("insertFromDrop");

  expect(event.defaultPrevented).toBe(true);
  expect(materialize(handle.getDoc())).toBe(" hello");
});
