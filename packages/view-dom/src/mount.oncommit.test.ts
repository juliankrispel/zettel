// @vitest-environment jsdom
// Transactions OUT (ADR 017, the mount transaction seam, Task 2): `MountHandle.onCommit`
// fires once per LOCAL commit with the exact committed Transaction + its origin (edit /
// dispatch / undo / redo). Distinct from `subscribe()`'s bare change-ping -- see the ADR's
// "which event fires when" note. `applyExternal` (Task 4) deliberately does NOT fire this
// channel (no echo); that's out of scope here, only designed for.
//
// Re-entrancy (amendment 1): a listener may synchronously call `dispatch` (a bot
// auto-responder, a lint-on-commit). That listener-initiated commit must run AFTER the
// current commit -> history -> render loop completes, never nested inside it -- asserted
// below by checking the DOC each firing observes, which would show the reentrant edit
// PREMATURELY if the guard were broken (a naive synchronous recursion).
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, positionCount, spliceAt, apply, type Doc, type Transaction } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const oneBlockDoc = (str: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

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

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
const selectIn = (el: Element, charOffset: number): void => {
  const { node, offset } = domPointAt(el, charOffset);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("onCommit fires with the exact committed txn + origin 'edit' for a programmatic insertText", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const before = handle.getDoc();
  let captured: { txn: Transaction; origin: string } | undefined;
  const unsubscribe = handle.onCommit((txn, meta) => { captured = { txn, origin: meta.origin }; });

  handle.insertText("X");

  expect(captured).toBeDefined();
  expect(captured!.origin).toBe("edit");
  // "the exact committed transaction" -- replaying it against the pre-commit doc
  // reproduces exactly the post-commit doc.
  expect(materialize(apply(before, captured!.txn))).toBe(materialize(handle.getDoc()));
  unsubscribe();
});

test("onCommit fires with origin 'edit' for a real keyboard gesture (beforeinput insertText)", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const p = root.querySelector("p")!;
  selectIn(p, 2);
  const before = handle.getDoc();
  let captured: { txn: Transaction; origin: string } | undefined;
  handle.onCommit((txn, meta) => { captured = { txn, origin: meta.origin }; });

  p.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true }));

  expect(captured).toBeDefined();
  expect(captured!.origin).toBe("edit");
  expect(materialize(apply(before, captured!.txn))).toBe(materialize(handle.getDoc()));
});

test("onCommit fires with the exact committed txn + origin 'dispatch' for MountHandle.dispatch", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const before = handle.getDoc();
  let captured: { txn: Transaction; origin: string } | undefined;
  handle.onCommit((txn, meta) => { captured = { txn, origin: meta.origin }; });

  handle.dispatch(spliceAt(handle.getDoc(), positionCount(handle.getDoc()), 0, [text(pid("ins", 0), "Y")]));

  expect(captured).toBeDefined();
  expect(captured!.origin).toBe("dispatch");
  expect(materialize(apply(before, captured!.txn))).toBe(materialize(handle.getDoc()));
});

test("onCommit fires with origin 'undo' for handle.undo(), and 'redo' for handle.redo()", () => {
  handle = mount(root, oneBlockDoc("hello"));
  handle.insertText("X");
  const beforeUndo = handle.getDoc();
  const captured: Array<{ txn: Transaction; origin: string }> = [];
  handle.onCommit((txn, meta) => { captured.push({ txn, origin: meta.origin }); });

  handle.undo();
  expect(captured).toHaveLength(1);
  expect(captured[0]!.origin).toBe("undo");
  expect(materialize(apply(beforeUndo, captured[0]!.txn))).toBe(materialize(handle.getDoc()));

  const beforeRedo = handle.getDoc();
  handle.redo();
  expect(captured).toHaveLength(2);
  expect(captured[1]!.origin).toBe("redo");
  expect(materialize(apply(beforeRedo, captured[1]!.txn))).toBe(materialize(handle.getDoc()));
});

test("unsubscribe stops further onCommit firings", () => {
  handle = mount(root, oneBlockDoc("hello"));
  let count = 0;
  const unsubscribe = handle.onCommit(() => { count++; });

  handle.insertText("X");
  expect(count).toBe(1);

  unsubscribe();
  handle.insertText("Y");
  expect(count).toBe(1);
});

test("an onCommit listener that synchronously calls dispatch has its commit run AFTER the current loop completes, in order, no stack overflow", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const seenDocs: string[] = [];
  const seenOrigins: string[] = [];
  let reentered = false;
  handle.onCommit((_txn, meta) => {
    seenDocs.push(materialize(handle!.getDoc()));
    seenOrigins.push(meta.origin);
    if (!reentered) {
      reentered = true;
      // Listener-initiated commit, synchronously, from inside the very first firing.
      handle!.dispatch(spliceAt(handle!.getDoc(), positionCount(handle!.getDoc()), 0, [text(pid("re", 0), "Z")]));
    }
  });

  handle.dispatch(spliceAt(handle.getDoc(), positionCount(handle.getDoc()), 0, [text(pid("ins", 0), "Y")]));

  // Both commits land, in order: the outer dispatch's commit fires onCommit FIRST, with
  // the doc as it stood right after THAT commit (not yet carrying the reentrant "Z" --
  // proof the reentrant dispatch was queued, not nested/recursed in synchronously).
  expect(seenOrigins).toEqual(["dispatch", "dispatch"]);
  expect(seenDocs[0]).toBe(" helloY");
  expect(seenDocs[1]).toBe(" helloYZ");
  expect(materialize(handle.getDoc())).toBe(" helloYZ");
});

test("an onCommit listener that synchronously calls dispatch during a NATIVE edit (beforeinput insertText) has its commit queued, never nested -- the view's own undoStack stays in the same order as History", () => {
  handle = mount(root, oneBlockDoc("hello"));
  const p = root.querySelector("p")!;

  // Reference model offset, resolved BEFORE any edit touches the doc, for the
  // caret the native gesture types at (the doc END, "hello"'s 5th char).
  selectIn(p, 5);
  const preEditSel = window.getSelection()!;
  const preEditOffset = handle.debugResolveDomPoint(preEditSel.anchorNode!, preEditSel.anchorOffset);

  const seenOrigins: string[] = [];
  let reentered = false;
  handle.onCommit((_txn, meta) => {
    seenOrigins.push(meta.origin);
    if (!reentered) {
      reentered = true;
      // Listener-initiated commit, synchronously, from inside the NATIVE
      // edit's own onCommit firing (not from a dispatch-triggered one, unlike
      // the test above) -- this is the case the false "can never be
      // listener-reentrant" comment on MountHandle's return object used to
      // claim was impossible for native gestures. `dispatch`'s own selBefore
      // is whatever the LIVE selection resolves to at the moment this
      // reentrant call actually RUNS (resolveRange() inside `dispatch`) --
      // queued (fixed) it runs only after the native gesture's own
      // writeCaret already moved the caret past the typed "X"; nested (bug)
      // it would run before that writeCaret, still seeing the PRE-edit caret.
      handle!.dispatch(spliceAt(handle!.getDoc(), positionCount(handle!.getDoc()), 0, [text(pid("re", 0), "Z")]));
    }
  });

  p.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));

  // Both commits land, in order: the NATIVE edit's own onCommit fires first
  // (origin "edit"), the reentrant dispatch's fires second (origin
  // "dispatch") -- proof it was queued behind the native commit's own
  // syncDom/pushUndo tail, not nested inside it.
  expect(seenOrigins).toEqual(["edit", "dispatch"]);
  expect(materialize(handle.getDoc())).toBe(" helloXZ");

  // History always undoes in commit order regardless of the bug (History.log
  // itself is untouched by the guard) -- so undo() #1 always removes the
  // dispatch's "Z" at the CONTENT level. The bug this test targets is the
  // VIEW's own undoStack: if the reentrant dispatch's pushUndo ran nested
  // (before the native edit's own pushUndo, instead of queued after it), the
  // two units land in undoStack in the WRONG order, and undo() #1 pops the
  // NATIVE unit instead of the dispatch unit -- restoring dispatch's OWN
  // selBefore one commit too early (see the listener's comment above: a
  // nested dispatch would have captured the PRE-edit caret, `preEditOffset`,
  // instead of the POST-edit one) -- caret/redo corruption, even though the
  // doc content above was already correct either way.
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" helloX");
  const selAfterUndo1 = window.getSelection()!;
  // The queued (fixed) dispatch ran AFTER the native edit's own writeCaret,
  // one position past `preEditOffset` (the single typed "X").
  expect(handle.debugResolveDomPoint(selAfterUndo1.anchorNode!, selAfterUndo1.anchorOffset)).toBe(preEditOffset + 1);

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello");
  const selAfterUndo2 = window.getSelection()!;
  expect(handle.debugResolveDomPoint(selAfterUndo2.anchorNode!, selAfterUndo2.anchorOffset)).toBe(preEditOffset);
});
