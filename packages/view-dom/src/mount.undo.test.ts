// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, emptyHistory, commit, spliceAt, tx } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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

  // A second, immediately-following undo() does NOT reach group-0's "ab".
  // This is a real, verified boundary of @zettel/model's History
  // (packages/model/src/history.ts), not a mount.ts bug: `topUnit` returns
  // the log's TAIL entry whenever its undoGroup is undefined -- which is
  // true both for an ordinary single edit AND for the "undo"-kind entry
  // `undo()` itself just appended. So a second undo() call, with no edit
  // committed in between, inverts THAT entry -- i.e. redoes the unit just
  // undone -- instead of walking back to the next-older one. Confirmed by a
  // standalone probe directly against @zettel/model's `undo`/`commit`
  // (two distinct undoGroups, two consecutive `undo()` calls: the second
  // reliably restores what the first had just removed). This matches
  // docs/undo-slice-verdict.md's own acknowledged v1 scope boundary:
  // "Selective undo of a non-tail unit is deferred... to whenever a
  // consumer needs to undo something other than the most recent unit" --
  // that consumer would be this task, and `History` is out of scope to
  // modify here. Asserting the REAL behavior rather than the naive
  // "walks back forever" expectation.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" Xab"); // redoes group-1, does not touch group-0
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
  // second, immediately-following undo() re-does the unit just undone
  // (History's tail-only `topUnit`), rather than reaching further back to
  // the original insert -- a verified @zettel/model v1 boundary, not a
  // mount.ts bug.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" xZ");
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
  // The undo above and the redo below are TWO SEPARATE user gestures, not
  // two signals of the same one -- flush the microtask queue between them so
  // the exactly-once `handled` guard (cleared via queueMicrotask, by design:
  // see mount.ts) has actually reset, exactly as it would between two real,
  // separately-dispatched browser keydowns.
  await Promise.resolve();
  fireCmdZ(/* shiftKey */ true);
  expect(materialize(handle.getDoc())).toBe(" a");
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
// getDoc() carries only {store, markOps}; a HistoryEntry produced by the
// SAME commit() mount.ts calls carries only {tx, base, undoGroup, kind,
// invertible, unitId} -- no lo/hi/caret/selection field anywhere.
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
  const t = tx({ origin: "user", agent: "user", undoGroup: "group-0" }, spliceAt(d0, 1, 0, [text(pid("user", 100), "a")]));
  const h1 = commit(h0, t, d0);
  const entry = h1.log[h1.log.length - 1]!;
  expect(Object.keys(entry).sort()).toEqual(["base", "invertible", "kind", "tx", "undoGroup", "unitId"]);
  // The transaction's own meta carries only origin/agent/undoGroup -- no lo/hi/caret.
  expect(Object.keys(t.meta).sort()).toEqual(["agent", "origin", "undoGroup"]);
});

// ---------------------------------------------------------------------------
// Unknown inputType
// ---------------------------------------------------------------------------

test("unknown inputType (formatBold) bails -- bailed() increments, no doc change", () => {
  handle = mount(root, oneBlockDoc());
  const before = materialize(handle.getDoc());
  fireBeforeInput(0, "formatBold");
  expect(handle.bailed()).toBe(1);
  expect(materialize(handle.getDoc())).toBe(before);
});

// ---------------------------------------------------------------------------
// Known limitation: single-level undo (accepted v1 scope)
//
// @zettel/model's History (packages/model/src/history.ts) is single-level
// only: `undo()` appends its inverse to the log's tail as an "undo"-kind
// entry, and `topUnit` always reads the tail -- so a SECOND consecutive
// undo(), with no edit committed in between, targets that "undo"-kind entry
// and REDOES the last unit rather than walking back to an older one. This is
// the same behavior already noted next to the "caret move between bursts"
// and "range op" coalescing tests above; the two tests below pin it as its
// own explicit, greppable, standalone spec pair -- one RED (skipped) for the
// multi-level behavior we actually want, one PASSING characterization of
// today's real (accepted) v1 toggle semantics -- independent of coalescing.
// See the user decision recorded for this slice: ship single-level undo now,
// fix multi-level walk-back in a named follow-up slice ("undo-engine
// multi-level").
// ---------------------------------------------------------------------------

test.skip("[FOLLOW-UP: undo-engine multi-level] two edits in separate bursts: undo, undo -> both undone; redo, redo -> both back", () => {
  // TARGET behavior for the follow-up "undo-engine multi-level" slice: this
  // is written as the behavior we WANT, not what History currently does --
  // it fails today (see the passing characterization test right below for
  // why) and stays skipped until that slice teaches `topUnit` to walk back
  // past its own tail "undo"-kind entries to an older edit. Un-skip it there.
  handle = mount(root, oneBlockDoc());

  // Edit A: its own burst.
  fireBeforeInput(0, "insertText", "a"); // caret 0 -> 1
  expect(materialize(handle.getDoc())).toBe(" a");

  // Move the caret: the next edit's lo (0) does not equal edit A's
  // lastCaretAfter (1), which is exactly what breaks the burst into a
  // separate group -- per the "caret move between bursts" test above.
  fireBeforeInput(0, "insertText", "X"); // new, separate burst (edit B)
  expect(materialize(handle.getDoc())).toBe(" Xa");

  // TARGET: two consecutive undos walk back through BOTH bursts, fully to
  // the pre-edit doc -- not toggle between the last two states.
  handle.undo();
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" ");

  // TARGET: two consecutive redos restore both bursts.
  handle.redo();
  handle.redo();
  expect(materialize(handle.getDoc())).toBe(" Xa");
});

test("v1 undo engine is single-level: consecutive undo toggles the last edit (redoes it) -- accepted limitation, see follow-up", () => {
  handle = mount(root, oneBlockDoc());

  // Edit A: its own burst.
  fireBeforeInput(0, "insertText", "a"); // caret 0 -> 1
  expect(materialize(handle.getDoc())).toBe(" a");

  // Move the caret (lo=0 != lastCaretAfter=1) -- edit B is a separate burst.
  fireBeforeInput(0, "insertText", "X");
  expect(materialize(handle.getDoc())).toBe(" Xa");

  // undo #1: pops the most-recent unit (edit B) -- back to the state right
  // after edit A.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" a");

  // undo #2: does NOT reach edit A. History's `topUnit`
  // (packages/model/src/history.ts) always reads the log's TAIL, which by
  // now is the "undo"-kind entry the FIRST undo() just appended -- so this
  // second, immediately-following undo() inverts THAT entry, i.e. REDOES
  // edit B, landing back on the exact post-B state instead of walking
  // further back to edit A. Accepted v1 limitation (single-level undo);
  // see the follow-up "undo-engine multi-level" slice and its skipped RED
  // spec directly above, which pins the behavior we actually want instead.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" Xa");
});
