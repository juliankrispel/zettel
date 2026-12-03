// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, emptyHistory, commit, spliceAt, tx } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// Task 3: session History wired into mount, with burst coalescing, view-side
// selection snapshots, and exactly-once undo/redo routing (Cmd+Z /
// historyUndo). Reuses mount.input.test.ts's real-dispatched-beforeinput
// convention throughout (jsdom's InputEvent never populates getTargetRanges,
// so every dispatch here goes through the valve's getSelection fallback --
// that's expected, not a gap; see mount.input.test.ts's note).
const oneBlockDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), ""));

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

// Places a real, collapsed DOM Selection at `charOffset` within the block's
// (sole) text node, then dispatches a real, cancelable, bubbling beforeinput
// InputEvent at rootEl. Re-queries the text node fresh on every call since
// reconcile may have patched/replaced it after a prior edit.
const fireBeforeInput = (charOffset: number, inputType: string, data: string | null = null): void => {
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

  const event = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireHistoryBeforeInput = (inputType: "historyUndo" | "historyRedo"): void => {
  const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireCmdZ = (shiftKey = false): void => {
  const event = new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// ---------------------------------------------------------------------------
// Coalescing (§C.1)
// ---------------------------------------------------------------------------

test("coalescing: 3 consecutive char inserts in one block collapse into ONE undo unit -- one undo() removes all 3", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a"); // caret 0 -> 1
  fireBeforeInput(1, "insertText", "b"); // caret 1 -> 2 (continues: same block, lo === lastCaretAfter)
  fireBeforeInput(2, "insertText", "c"); // caret 2 -> 3 (continues)
  expect(materialize(handle.getDoc())).toBe(" abc");

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" "); // all three popped as ONE unit
});

test("coalescing: a caret move between bursts breaks the group into TWO distinct undo units", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a"); // group-0
  fireBeforeInput(1, "insertText", "b"); // continues group-0 (caret advanced, same block)
  expect(materialize(handle.getDoc())).toBe(" ab");

  // A caret move: the next edit's lo does NOT equal lastCaretAfter -- this is
  // exactly what breaks a burst per the coalescing policy, whether or not the
  // browser ever fired a distinct "selection moved" signal of its own.
  fireBeforeInput(0, "insertText", "X"); // new group (group-1)
  expect(materialize(handle.getDoc())).toBe(" Xab");

  // ONE undo pops the most-recent unit (group-1, just "X") as a whole --
  // proof the caret move genuinely started a SEPARATE unit from group-0,
  // not that everything merged into one.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" ab");

  // A second, immediately-following undo() now WALKS BACK to group-0 and
  // removes it too, instead of redoing group-1. @zettel/model's History
  // (packages/model/src/history.ts) derives `topUnitToUndo` from
  // the log's net (skip-undone) frontier, not a tail-only read, so it steps
  // past its own "undo"-kind entry to the next real, still-live edit. This
  // is exactly the proof this test exists for: group-0 ("ab") and group-1
  // ("X") were genuinely two distinct units, now demonstrated cleanly by
  // undoing both in sequence rather than by a same-unit redo toggle. See the
  // undo-engine-multilevel slice.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" "); // walks back and removes group-0 too
});

test("coalescing: a range op (non-collapsed replace) does not continue a prior burst", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "xy")));
  fireBeforeInput(2, "insertText", "a"); // caret 2 -> 3, group-0, appends after "xy" -> "xya"
  expect(materialize(handle.getDoc())).toBe(" xya");

  // Now select "ya" (offsets 1..3 in "xya") and type over it -- a genuine
  // range replace, must start its own group even though it happens to land
  // right after the prior burst's caret.
  const p = root.querySelector("p")!;
  const textNode = p.firstChild!;
  const r = document.createRange();
  r.setStart(textNode, 1);
  r.setEnd(textNode, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  const event = new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  expect(materialize(handle.getDoc())).toBe(" xZ");

  handle.undo(); // pops only the range replace -- its own unit, did not merge with the prior insert
  expect(materialize(handle.getDoc())).toBe(" xya");
  // See the identical note in the "caret move between bursts" test above: a
  // second, immediately-following undo() now WALKS BACK past its own
  // "undo"-kind tail entry to the next real, still-live edit -- group-0 (the
  // "a" insert) -- rather than redoing the range replace. Proves the range
  // replace and the prior insert were genuinely two distinct units.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" xy");
});

// Fixed-review bug: the burst continue-check used `lo === lastCaretAfter` for
// BOTH the pure-insert case and the collapsed-backward-delete case. That's
// correct for an insert (the insert starts AT the last caret), but wrong for
// a backward delete -- a collapsed Backspace's target range is
// [caret-1, caret), so its `lo` is caret-1, never equal to `lastCaretAfter`
// (the resting caret itself). The right comparison for a backward delete is
// `hi === lastCaretAfter`: the delete ENDS at the last caret position, and
// after it the caret sits at `lo` -- exactly the next backspace's `hi`. Using
// a pre-existing "abc" (not freshly typed) keeps this test isolated from the
// insert burst: `lastGroup` starts null, so the FIRST backspace can never
// "continue" anything regardless of the bug -- only the 2nd and 3rd
// backspaces exercise the caret-adjacency check this fix changes.
test("coalescing: 3 consecutive backspaces (deleteContentBackward) collapse into ONE undo unit -- one undo() restores all 3 chars", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abc")));
  fireBeforeInput(3, "deleteContentBackward"); // caret 3 -> 2, deletes 'c' (fresh group -- no prior burst)
  fireBeforeInput(2, "deleteContentBackward"); // caret 2 -> 1, deletes 'b' (should continue: hi === lastCaretAfter)
  fireBeforeInput(1, "deleteContentBackward"); // caret 1 -> 0, deletes 'a' (should continue)
  expect(materialize(handle.getDoc())).toBe(" ");

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" abc"); // all three popped as ONE unit
});

// Control assertion: a caret move between backspaces must still BREAK the
// burst -- proves the fix's `hi === lastCaretAfter` check is a genuine
// adjacency test, not something that accidentally coalesces unrelated
// deletes.
test("coalescing: a caret move between backspaces breaks the group into TWO distinct undo units", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcde")));
  fireBeforeInput(5, "deleteContentBackward"); // caret 5 -> 4, deletes 'e' (fresh group)
  fireBeforeInput(4, "deleteContentBackward"); // caret 4 -> 3, deletes 'd' (continues: hi === lastCaretAfter)
  expect(materialize(handle.getDoc())).toBe(" abc");

  // A caret move: dispatched at offset 1, not offset 3 (lastCaretAfter) --
  // this edit's hi (1) does not equal lastCaretAfter (3), which must break
  // the burst into a separate unit.
  fireBeforeInput(1, "deleteContentBackward"); // deletes 'a' -> "bc"
  expect(materialize(handle.getDoc())).toBe(" bc");

  // ONE undo pops only the most-recent unit (the lone 'a' delete) -- proof
  // the caret move genuinely started a SEPARATE unit from the "e"/"d" burst,
  // not that everything merged into one.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" abc");
});

// ---------------------------------------------------------------------------
// Exactly-once undo/redo routing (pin 4)
// ---------------------------------------------------------------------------

test("exactly-once: a keydown Cmd+Z AND a historyUndo beforeinput for the SAME gesture only undo once", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireBeforeInput(1, "insertText", "b");
  expect(materialize(handle.getDoc())).toBe(" ab");

  // Simulate a real browser's double signal for one Cmd+Z gesture: keydown
  // fires first (synchronously handled), then the browser's own beforeinput
  // historyUndo for the same keypress -- both dispatched before any
  // microtask runs, exactly like a real synchronous event dispatch.
  fireCmdZ();
  fireHistoryBeforeInput("historyUndo");

  // Only ONE undo unit should have been popped: the whole 2-char burst is one
  // group, so a single undo empties it back to the start -- if BOTH signals
  // had called History.undo, there would be nothing left to undo a second
  // time (already at the bottom) and this assertion still passes; the real
  // witness is the redo-count check below, which would fail if undo fired
  // twice (redoStack would only ever get ONE entry pushed per doUndo call).
  expect(materialize(handle.getDoc())).toBe(" ");

  // Redo once should fully restore "ab" -- if the guard had failed and BOTH
  // signals called doUndo (and hence pushed twice to the internal redoStack
  // in a way that desynced from History), a single redo would not cleanly
  // restore the whole burst.
  handle.redo();
  expect(materialize(handle.getDoc())).toBe(" ab");
});

test("exactly-once: a bare keydown Cmd+Z with no accompanying beforeinput still undoes exactly once", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  expect(materialize(handle.getDoc())).toBe(" a");
  fireCmdZ();
  expect(materialize(handle.getDoc())).toBe(" ");
});

test("exactly-once: Cmd+Shift+Z redoes", async () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireCmdZ();
  expect(materialize(handle.getDoc())).toBe(" ");
  // Two separate gestures, a task apart.
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireCmdZ(/* shiftKey */ true);
  expect(materialize(handle.getDoc())).toBe(" a");
});

// A second keydown is never the pair of a first one: a gesture's pair is the other KIND of signal.
// Before, a bare keydown armed the guard until a timer fired, and a second press arriving before
// that timer was swallowed (seen in the browser suites as an undo or redo press with no effect).
test("exactly-once: two bare Cmd+Z keydowns in one task undo two units", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireBeforeInput(0, "insertText", "X"); // caret moved: a second unit
  expect(materialize(handle.getDoc())).toBe(" Xa");
  fireCmdZ();
  fireCmdZ();
  expect(materialize(handle.getDoc())).toBe(" ");
});

test("exactly-once: a bare Cmd+Z then a bare Cmd+Shift+Z in one task undoes and redoes", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireCmdZ();
  fireCmdZ(true);
  expect(materialize(handle.getDoc())).toBe(" a");
});

test("exactly-once: two presses whose beforeinputs both arrive late undo two units, not three", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireBeforeInput(0, "insertText", "X");
  fireBeforeInput(0, "insertText", "Y");
  expect(materialize(handle.getDoc())).toBe(" YXa");
  fireCmdZ();
  fireCmdZ();
  fireHistoryBeforeInput("historyUndo");
  fireHistoryBeforeInput("historyUndo");
  expect(materialize(handle.getDoc())).toBe(" a");
});

test("exactly-once: two historyUndo beforeinputs in one task undo two units", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  fireBeforeInput(0, "insertText", "X");
  fireHistoryBeforeInput("historyUndo");
  fireHistoryBeforeInput("historyUndo");
  expect(materialize(handle.getDoc())).toBe(" ");
});

// ---------------------------------------------------------------------------
// Selection restore
// ---------------------------------------------------------------------------

test("selection restore: after undo, the DOM Selection equals the pre-edit selBefore", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "xy")));

  // Select "xy" entirely (model offsets [1,3)) and type over it -- selBefore
  // for this unit must be the pre-edit [1,3) span, not a collapsed caret.
  const p = root.querySelector("p")!;
  const textNode = p.firstChild!;
  const r = document.createRange();
  r.setStart(textNode, 0);
  r.setEnd(textNode, 2);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  const event = new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  expect(materialize(handle.getDoc())).toBe(" Z");

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" xy");

  // The restored Selection must span the whole original "xy" text node again
  // (a real range, not collapsed to one endpoint) -- exactly selBefore.
  const restored = window.getSelection()!;
  expect(restored.rangeCount).toBe(1);
  const rr = restored.getRangeAt(0);
  expect(rr.collapsed).toBe(false);
  const restoredText = root.querySelector("p")!.firstChild as Text;
  expect(rr.startContainer).toBe(restoredText);
  expect(rr.startOffset).toBe(0);
  expect(rr.endContainer).toBe(restoredText);
  expect(rr.endOffset).toBe(2);
});

test("selection restore: after undoing a collapsed insert, the caret returns to the pre-edit collapsed position", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" ");

  const restored = window.getSelection()!;
  expect(restored.rangeCount).toBe(1);
  expect(restored.getRangeAt(0).collapsed).toBe(true);
});

// ---------------------------------------------------------------------------
// Doc-purity (the hard constraint): no caret/selection field may ever enter
// the model Doc/Transaction/History. Structural checks, matching the brief:
// getDoc() carries only {store, markOps}; a HistoryEntry produced by the SAME commit() mount.ts
// calls carries only {tx, base, undoGroup, kind, unitId} -- no lo/hi/caret/selection
// field anywhere.
// ---------------------------------------------------------------------------

test("doc-purity: getDoc() is structurally just {store, markOps} -- no selection field", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "insertText", "a");
  const d = handle.getDoc();
  expect(Object.keys(d).sort()).toEqual(["markOps", "store"]);
});

test("doc-purity: a HistoryEntry produced by @zettel/model's commit() (the exact function mount.ts calls) carries no caret field", () => {
  const d0 = oneBlockDoc();
  const h0 = emptyHistory("user");
  const t = tx({ origin: "user", peer: "user", undoGroup: "group-0" }, spliceAt(d0, 1, 0, [text(pid("user", 100), "a")]));
  const h1 = commit(h0, t, d0);
  const entry = h1.log[h1.log.length - 1]!;
  expect(Object.keys(entry).sort()).toEqual(["base", "kind", "tx", "undoGroup", "unitId"]);
  // The transaction's own meta carries only origin/peer/undoGroup -- no lo/hi/caret.
  expect(Object.keys(t.meta).sort()).toEqual(["origin", "peer", "undoGroup"]);
});

// ---------------------------------------------------------------------------
// Unknown inputType
// ---------------------------------------------------------------------------

test("collapsed formatBold stores a pending mark -- no bail, no doc change (M3.2b pending-format)", () => {
  handle = mount(root, oneBlockDoc());
  const before = materialize(handle.getDoc());
  fireBeforeInput(0, "formatBold");
  // M3.2b replaces the old collapsed-format bail with a transient, view-only
  // pending mark (see mount.pending.test.ts): the event is "handled"
  // (preventDefault, no bailed() increment) even though the Doc is untouched.
  expect(handle.bailed()).toBe(0);
  expect(materialize(handle.getDoc())).toBe(before);
});

// ---------------------------------------------------------------------------
// Multi-level undo (walk-back) -- RESOLVED
//
// @zettel/model's History (packages/model/src/history.ts) used to be
// single-level only: `undo()` appended its inverse to the log's tail as an
// "undo"-kind entry, and `topUnit` always read the tail -- so a SECOND
// consecutive undo(), with no edit committed in between, targeted that
// "undo"-kind entry and REDOED the last unit rather than walking back to an
// older one. The "undo-engine multi-level" slice closed this: `History` now
// derives `topUnitToUndo`/`topUnitToRedo` from the log's net (skip-undone)
// frontier, so consecutive undos genuinely walk back through distinct units,
// and consecutive redos walk forward again -- until a fresh edit is
// committed, which clears redo eligibility for everything before it (the
// undone entries stay in the append-only log, unreachable but not deleted).
// See the fuzz walk
// property in packages/fuzz.
// ---------------------------------------------------------------------------

test("[undo-engine multi-level] two edits in separate bursts: undo, undo -> both undone; redo, redo -> both back", () => {
  handle = mount(root, oneBlockDoc());

  // Edit A: its own burst.
  fireBeforeInput(0, "insertText", "a"); // caret 0 -> 1
  expect(materialize(handle.getDoc())).toBe(" a");

  // Move the caret: the next edit's lo (0) does not equal edit A's
  // lastCaretAfter (1), which is exactly what breaks the burst into a
  // separate group -- per the "caret move between bursts" test above.
  fireBeforeInput(0, "insertText", "X"); // new, separate burst (edit B)
  expect(materialize(handle.getDoc())).toBe(" Xa");

  // Two consecutive undos walk back through BOTH bursts, fully to the
  // pre-edit doc -- not toggle between the last two states.
  handle.undo();
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" ");

  // Two consecutive redos restore both bursts.
  handle.redo();
  handle.redo();
  expect(materialize(handle.getDoc())).toBe(" Xa");
});

test("[undo-engine multi-level] three edits in separate bursts: three consecutive undos progressively walk back through each one", () => {
  handle = mount(root, oneBlockDoc());

  // Edit A: its own burst.
  fireBeforeInput(0, "insertText", "a"); // caret 0 -> 1
  expect(materialize(handle.getDoc())).toBe(" a");

  // Edit B: caret reset to 0 breaks the burst (lo=0 != lastCaretAfter=1).
  fireBeforeInput(0, "insertText", "X");
  expect(materialize(handle.getDoc())).toBe(" Xa");

  // Edit C: caret reset to 0 again breaks the burst a second time
  // (lo=0 != lastCaretAfter=1 from edit B).
  fireBeforeInput(0, "insertText", "Q");
  expect(materialize(handle.getDoc())).toBe(" QXa");

  // Each undo walks back exactly one unit, in order, past its own prior
  // "undo"-kind tail entries -- not a two-state toggle. Asserting each
  // intermediate state (not just the final one) is what distinguishes this
  // from the pair test above: it pins that the walk is a genuine multi-step
  // stack, not just "undo reaches one step further than before".
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" Xa"); // pops edit C
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" a"); // pops edit B
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" "); // pops edit A -- back to the pre-edit doc
});
