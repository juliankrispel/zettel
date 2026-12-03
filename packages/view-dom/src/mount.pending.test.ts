// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, defaultMarks } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { toggleMark } from "./commands.js";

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

const fireFormatKeydown = (key: "b" | "i" | "u" | "x", shiftKey = false): void => {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey: true,
    metaKey: false,
    shiftKey,
    cancelable: true,
    bubbles: true,
  });
  root.dispatchEvent(event);
};

const fireFormatBeforeInput = (
  inputType: "formatBold" | "formatItalic" | "formatUnderline" | "formatStrikeThrough",
): void => {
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
  handle.run(toggleMark(defaultMarks.bold)); // real (non-collapsed) toggle -- bolds the whole word in the Doc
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

test("underline and strikethrough can both be pending and are applied to the next typed run", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0);
  fireFormatKeydown("u");
  await Promise.resolve();
  selectRange(0, 0);
  fireFormatKeydown("x", true);

  expect(handle.activeMarks()).toEqual({ underline: true, strikethrough: true });

  await Promise.resolve();
  fireInsertText(0, "x");
  expect(root.querySelector("u > s")?.textContent).toBe("x");
  expect(handle.activeMarks()).toEqual({ underline: true, strikethrough: true });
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

  handle.run(toggleMark(defaultMarks.bold));

  expect(handle.activeMarks()).toEqual({ bold: true });
  expect(handle.getDoc()).toBe(before); // no doc mutation from a collapsed toggleMark either
});

// ---------------------------------------------------------------------------
// Task 2: typing CONSUMES the pending marks; selectionchange lifecycle
// (persist across a typing burst, clear on a non-typing caret move).
// ---------------------------------------------------------------------------

// Dispatches a real, cancelable, bubbling insertText beforeinput at rootEl,
// with the live DOM Selection collapsed at `charOffset` first -- mirrors
// mount.undo.test.ts's fireBeforeInput convention (jsdom's InputEvent has no
// getTargetRanges, so this always goes through the valve's getSelection
// fallback, same as every other beforeinput-driven test in this package).
const fireInsertText = (charOffset: number, data: string): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// Dispatches a real selectionchange event at `document` -- mount listens
// there (Selection is a document-global object), not at rootEl.
const fireSelectionChange = (): void => {
  document.dispatchEvent(new Event("selectionchange"));
};

test("consume across a burst: collapsed Ctrl+B, then two insertText chars -> both bold, ONE <strong>, one undo removes the whole run", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0); // collapsed caret at the very start
  fireFormatKeydown("b");
  expect(handle.activeMarks()).toEqual({ bold: true });

  // Let the exactly-once `handled` guard clear (a microtask, set by the
  // keydown gesture above) before dispatching the insertText beforeinput --
  // otherwise onInput's residual-native-edit suppression (handled===true)
  // would swallow it, same as mount.pending.test.ts's other multi-gesture
  // tests already do between two format toggles.
  await Promise.resolve();
  fireInsertText(0, "h");
  fireInsertText(1, "i");

  const strongs = root.querySelectorAll("strong");
  expect(strongs.length).toBe(1);
  expect(strongs[0]!.textContent).toBe("hi");

  // The model itself saw real mark ops -- only after typing (Doc-purity: the
  // pending toggle alone never touched the Doc; these two chars did).
  const p = root.querySelector("p");
  expect(p?.textContent).toBe("hihello");

  // One undo removes the WHOLE "hi" run (insert + its marks are one unit).
  handle.undo();
  expect(root.querySelector("p")?.textContent).toBe("hello");
  expect(root.querySelector("strong")).toBeNull();
});

test("persist through the burst's own caret advance: Ctrl+B, type 'h' (caret advances), type 'i' -> both still bold", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0);
  fireFormatKeydown("b");
  await Promise.resolve(); // let the exactly-once `handled` guard clear before typing

  fireInsertText(0, "h"); // caret advances 0 -> 1; the resulting selectionchange must NOT clear pending
  fireSelectionChange(); // jsdom doesn't dispatch this on its own -- simulate what writeCaret's Selection change would trigger
  expect(handle.activeMarks()).toEqual({ bold: true }); // still armed -- caret's own typing-advance, not a move

  fireInsertText(1, "i");
  const strongs = root.querySelectorAll("strong");
  expect(strongs.length).toBe(1);
  expect(strongs[0]!.textContent).toBe("hi");
});

test("both marks consumed: collapsed Ctrl+B + Ctrl+I, type 'x' -> bold AND italic, nested <strong><em>", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0);
  fireFormatKeydown("b");
  await Promise.resolve(); // separate gesture -- let the exactly-once guard clear
  selectRange(0, 0);
  fireFormatKeydown("i");
  expect(handle.activeMarks()).toEqual({ bold: true, italic: true });
  await Promise.resolve(); // let the exactly-once `handled` guard clear before typing

  fireInsertText(0, "x");

  const strong = root.querySelector("strong");
  expect(strong).not.toBeNull();
  const em = strong?.querySelector("em");
  expect(em).not.toBeNull();
  expect(em?.textContent).toBe("x");
});

test("clear on caret move: collapsed Ctrl+B, then a selectionchange to a DIFFERENT offset (no typing) clears pending", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  fireFormatKeydown("b");
  expect(handle.activeMarks()).toEqual({ bold: true });

  selectRange(4, 4); // moved the caret WITHOUT typing
  fireSelectionChange();

  // Pending cleared -- back to the (empty) marks-at-caret for plain "hello" text.
  expect(handle.activeMarks()).toEqual({});

  // A subsequently typed char is NOT bold. Let the exactly-once `handled`
  // guard clear (armed by the keydown gesture above) before dispatching.
  await Promise.resolve();
  fireInsertText(4, "z");
  expect(root.querySelector("strong")).toBeNull();
  expect(root.querySelector("p")?.textContent).toBe("hellzo");
});

test("a non-insert edit clears pending: collapsed Ctrl+B, then Backspace", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  fireFormatKeydown("b");
  expect(handle.activeMarks()).toEqual({ bold: true });
  await Promise.resolve(); // let the exactly-once `handled` guard clear before the Backspace beforeinput

  // A collapsed backward delete: the valve's fallback-arm degradation
  // synthesizes [caret-1, caret) for it (see mount.ts's FALLBACK-ARM
  // DEGRADATION comment) -- this is NOT a pure insert, so pending must clear.
  const p = root.querySelector("p")!;
  const range = document.createRange();
  range.setStart(p.firstChild!, 2);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
  root.dispatchEvent(event);

  expect(handle.activeMarks()).toEqual({});

  fireInsertText(1, "Z");
  expect(root.querySelector("strong")).toBeNull();
});

// Post-review regression: clearPending() must reset pendingCaret (not just
// pendingMarks), or activeMarks()'s `pendingCaret === r.lo` gate stays wired
// to the OLD toggle offset -- if a later, unrelated caret happens to land
// back at that exact offset, activeMarks would wrongly report `{}` instead of
// falling through to the Doc's real (bold) marks-at-caret.
test("clearPending resets pendingCaret: toggling bold OFF inside a bold run, then a caret move, still reports {bold:true} at that run", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold)); // real (non-collapsed) toggle -- bolds the whole word in the Doc
  expect(root.querySelector("strong")).not.toBeNull();

  selectRange(2, 2); // collapsed, inside the bold run
  fireFormatKeydown("b"); // toggles pending OFF (init-from-caret: bold -> {})
  expect(handle.activeMarks()).toEqual({});

  // A caret move (not typing) clears pending -- via clearPending(), which
  // must reset pendingCaret too.
  selectRange(3, 3);
  fireSelectionChange();

  // Back at offset 2 (still inside the bold run): must report {bold:true}
  // again, not a stale {} left over from the emptied pending toggle.
  selectRange(2, 2);
  expect(handle.activeMarks()).toEqual({ bold: true });
});

// ---------------------------------------------------------------------------
// Hardening (final whole-branch review): pending must clear EXPLICITLY on a
// non-collapsed format toggle and the burst-consume gate must verify the
// insert lands exactly at the armed caret -- both make the state machine
// robust-by-construction rather than dependent on real-browser
// `selectionchange` timing (jsdom, this file's environment, never fires it
// on its own -- these two tests are the only ones that would catch a
// regression here).
// ---------------------------------------------------------------------------

// Fix 1 (spec §B/§D): applying a mark to a real, non-collapsed RANGE --
// whether via the keyboard's non-collapsed tryFormat branch or the
// programmatic toggleMark's non-collapsed branch, both of which route
// through doMark -- must explicitly clear any pending toggle armed
// elsewhere. In a real browser this happens "for free" because selecting a
// range fires selectionchange before the toggle; jsdom does not, so this
// test exercises the explicit clear doMark must now perform.
test("Fix 1: a non-collapsed toggleMark explicitly clears an unrelated armed pending toggle (no selectionchange)", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0); // collapsed caret at the start, away from the range below
  fireFormatKeydown("b"); // arms pendingCaret=0, pendingMarks={bold:true}
  expect(handle.activeMarks()).toEqual({ bold: true });
  await Promise.resolve(); // let the exactly-once `handled` guard clear

  // WITHOUT firing selectionchange: select a real range elsewhere (leaving
  // the doc's first text node -- and hence fireInsertText's plain-text
  // assumption at offset 0 below -- untouched) and apply a DIFFERENT mark
  // via the programmatic (non-collapsed) toggleMark path.
  selectRange(3, 5); // "lo"
  handle.run(toggleMark(defaultMarks.italic));
  expect(root.querySelector("em")?.textContent).toBe("lo"); // the range toggle itself took effect

  // The stale pending toggle at offset 0 must be gone: activeMarks() back at
  // the original armed caret must NOT echo the stale {bold:true} -- it must
  // fall through to the Doc's real (empty) marks-at-caret there.
  selectRange(0, 0);
  expect(handle.activeMarks()).toEqual({});

  // A subsequently-typed char at that caret is NOT bold either.
  fireInsertText(0, "Z");
  expect(root.querySelector("strong")).toBeNull();
  expect(root.querySelector("p")?.textContent).toBe("Zhello");
});

// Fix 2 (defensive): the insert-consume gate must additionally verify the
// insert lands exactly at `pendingExpectedCaret` -- if the caret somehow
// moved without a selectionchange ever firing (unreachable in a real
// browser, but jsdom lets us force it), pending must NOT be wrongly applied
// to a run at the wrong offset; instead the insert away from the armed caret
// ends the pending intent.
test("Fix 2: an insert at an offset OTHER than the armed caret does not consume pending (no selectionchange)", async () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 0); // collapsed caret at offset 0
  fireFormatKeydown("b"); // arms pendingCaret=0, pendingExpectedCaret=0
  expect(handle.activeMarks()).toEqual({ bold: true });
  await Promise.resolve(); // let the exactly-once `handled` guard clear

  // WITHOUT firing selectionchange, insert at a DIFFERENT offset (4) --
  // simulates the caret having moved out from under the armed pending toggle
  // with no selectionchange notification ever reaching mount.
  fireInsertText(4, "Z");

  // The inserted char must NOT be bold -- pending must not wrongly apply at
  // the mismatched offset.
  expect(root.querySelector("strong")).toBeNull();
  expect(root.querySelector("p")?.textContent).toBe("hellZo");

  // Pending must also be fully cleared as a result (the else-branch ends the
  // pending intent rather than leaving it stale).
  expect(handle.activeMarks()).toEqual({});
});
