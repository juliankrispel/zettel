// @vitest-environment jsdom
// tools/newsprint/web/selection-comment.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, serialize } from "@zettel/model";
import type { Allocator } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { isBodyBlock, readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { createWriter } from "./writes.ts";
import { attachSelectionAffordance, AFFORDANCE_CLASS } from "./selection-comment.ts";

const SEL = `.${AFFORDANCE_CLASS}`;

// A dedicated `parent` per test -- the affordance is appended as a SIBLING of `host`, never a
// child of it (selection-comment.ts's own doc comment explains why), so queries are scoped to
// `parent`, not the shared `document.body`, or one test's leftover button would be visible to
// the next.
const setup = (initial: { from: number; to: number } | null = null) => {
  const parent = document.createElement("div");
  const host = document.createElement("div");
  parent.append(host);
  document.body.append(parent);

  let current = initial;
  const calls: { from: number; to: number }[] = [];
  const detach = attachSelectionAffordance({
    host,
    getSelection: () => current,
    onComment: (from, to) => calls.push({ from, to }),
  });

  return {
    host,
    calls,
    detach,
    setSelection: (r: { from: number; to: number } | null): void => { current = r; },
    mouseup: (target: EventTarget = host): void => {
      target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    affordances: (): NodeListOf<Element> => parent.querySelectorAll(SEL),
  };
};

test("a collapsed selection (from === to) shows no affordance", () => {
  const { setSelection, mouseup, affordances } = setup();
  setSelection({ from: 5, to: 5 });
  mouseup();
  expect(affordances().length).toBe(0);
});

// The nested-host limitation ADR 017 documents: a selection inside e.g. a table cell resolves
// to null, not a bogus root offset -- selectionOffsets() itself can't answer, so there is
// nothing for this module to anchor a comment to either.
test("a selection selectionOffsets() cannot resolve (null) shows no affordance", () => {
  const { setSelection, mouseup, affordances } = setup();
  setSelection(null);
  mouseup();
  expect(affordances().length).toBe(0);
});

test("a real selection shows ONE affordance whose click calls onComment with exactly those offsets", () => {
  const { setSelection, mouseup, affordances, calls } = setup();
  setSelection({ from: 3, to: 9 });
  mouseup();
  const found = affordances();
  expect(found.length).toBe(1);
  (found[0] as HTMLElement).click();
  expect(calls).toEqual([{ from: 3, to: 9 }]);
});

test("a second mouseup replaces the affordance rather than accumulating", () => {
  const { setSelection, mouseup, affordances, calls } = setup();
  setSelection({ from: 3, to: 9 });
  mouseup();
  setSelection({ from: 20, to: 24 });
  mouseup();
  const found = affordances();
  expect(found.length, "exactly one affordance survives a second mouseup").toBe(1);
  (found[0] as HTMLElement).click();
  expect(calls, "the survivor reflects the NEWEST selection, not the first").toEqual([{ from: 20, to: 24 }]);
});

test("a mouseup that resolves to nothing removes a stale affordance from a prior selection", () => {
  const { setSelection, mouseup, affordances } = setup();
  setSelection({ from: 3, to: 9 });
  mouseup();
  expect(affordances().length).toBe(1);
  setSelection({ from: 12, to: 12 }); // now collapsed
  mouseup();
  expect(affordances().length, "a stale affordance must not survive a mouseup with nothing to show").toBe(0);
});

test("detaching removes a currently-shown affordance and stops listening for further mouseups", () => {
  const { setSelection, mouseup, affordances, detach } = setup();
  setSelection({ from: 3, to: 9 });
  mouseup();
  expect(affordances().length).toBe(1);

  detach();
  expect(affordances().length, "detach removes the live affordance").toBe(0);

  setSelection({ from: 1, to: 2 });
  mouseup();
  expect(affordances().length, "detach also stops the mouseup listener -- no new affordance appears").toBe(0);
});

// mousedown -> mouseup -> click is ONE browser gesture. A naive "remove on every mouseup"
// would fire on the affordance's OWN mouseup (the user releasing the mouse ON the button, as
// part of clicking it) and remove the very element the pending click is about to land on.
test("a mouseup on the affordance itself does not remove it before its own click can land", () => {
  const { setSelection, mouseup, affordances, calls } = setup();
  setSelection({ from: 3, to: 9 });
  mouseup();
  const btn = affordances()[0] as HTMLElement;
  expect(btn, "fixture: the affordance must exist before this gate means anything").toBeTruthy();

  mouseup(btn); // the mouseup half of clicking the button itself
  expect(affordances().length, "the affordance survives a mouseup targeting itself").toBe(1);

  btn.click();
  expect(calls, "the click that follows still lands").toEqual([{ from: 3, to: 9 }]);
});

// ---- end-to-end: the real production seam, not stubs on either side ------------------------
//
// Everything above proves the pure DECISION with a stubbed `getSelection`/`onComment`. This one
// proves the WIRING main.ts does is honest: a REAL `editor.selectionOffsets()` reading a REAL
// DOM Selection, feeding a REAL `writer.comment(from, to)` (Task 8's one write door), read back
// through `readThreads` -- never the test's own arithmetic -- so an off-by-one at EITHER end of
// the selection would show up as a wrong `anchorText` rather than being masked by comparing
// offsets to offsets.

const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

test("a real DOM selection's affordance click anchors a thread to EXACTLY the selected text", () => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, "Zettel is different.", 1_785_000_000_000);

  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);

  const writer = createWriter({
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
  });

  // "is different" starts and ends INSIDE the text run -- an off-by-one at either edge would
  // anchor one character short or long, and only comparing the exact string catches that (see
  // the block comment above: comparing offsets to offsets cannot).
  const SELECTED = "is different";
  const textNode = root.querySelector("p")!.firstChild as Text;
  const start = textNode.data.indexOf(SELECTED);
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, start + SELECTED.length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  let mintedHandle: string | null = null;
  const detach = attachSelectionAffordance({
    host: root,
    getSelection: () => editor.selectionOffsets(),
    onComment: (from, to) => { mintedHandle = writer.comment(from, to); },
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  const btn = root.parentElement!.querySelector(SEL) as HTMLElement;
  expect(btn, "fixture: the affordance must appear over a real, resolvable selection").toBeTruthy();
  btn.click();

  expect(mintedHandle, "writer.comment must return the new thread's handle").not.toBeNull();
  const thread = readThreads(editor.doc).find((t) => t.handle === mintedHandle);
  expect(thread, "the minted thread must be readable back through readThreads").toBeTruthy();
  expect(
    thread!.anchorText,
    "the anchor must be EXACTLY the selected string -- an off-by-one at either end would fail this",
  ).toBe(SELECTED);

  detach();
  editor.destroy();
});
