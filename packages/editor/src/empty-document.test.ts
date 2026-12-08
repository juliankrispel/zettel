// @vitest-environment jsdom
//
// THE EMPTY-DOCUMENT INVARIANT.
//
// Reported 2026-08-06 as data loss: backspace in an empty comment composer left the author
// typing into a surface that saved nothing. Root cause -- the backspace deletes the only block
// marker, the document reaches ZERO blocks, and Chromium then accepts typing directly into the
// contenteditable host as raw text nodes the model never sees. Everything downstream reads the
// model, so the text is gone at save time even though the author can see it on screen.
//
// Raw DOM text the model never sees is a SECOND SOURCE OF DOCUMENT TRUTH, which is precisely
// what the rule "the editor derives from the model" exists to forbid.
//
// THE INVARIANT IS STATED VIEW-SIDE, deliberately. "A document never has zero blocks" would be
// wrong under collaboration -- a peer can legitimately tombstone the last block in an
// append-only record, and the model must be able to represent that. What must hold is:
//
//   a projection with zero body blocks renders as ONE EMPTY PARAGRAPH BACKED BY A MINTED
//   BLOCK, so there is never a DOM position a keystroke can land in that the model does not own.
//
// Stated that way the multi-seat case comes for free: a peer emptying the document leaves every
// other seat with a real, owned block to type into rather than a hole.
//
// WHY THESE ASSERTIONS AND NOT `textContent`: the defect's signature is that the DOM looks
// right while the model is empty. Asserting on rendered text would pass while the bug stands.
// Every assertion below reads the MODEL (`editor.doc`) or the block structure the model owns.
import { test, expect, beforeEach, afterEach, describe } from "vitest";
import { isDeleted, materialize, sumTree, type Doc } from "@zettel/model";
import { blocks as defaultBlocks, kit, setBlockType } from "@zettel/kit";
import { createEditor, project, type BlockNode, type Editor } from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

const fireBeforeInput = (host: HTMLElement, inputType: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true }));
};

const caretAtStart = (host: HTMLElement): void => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode();
  const r = document.createRange();
  if (t) r.setStart(t, 0); else r.setStart(host.firstChild ?? host, 0);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};

/** Blocks the model actually owns -- not what the DOM happens to be showing. */
const modelBlocks = (e: Editor): BlockNode[] =>
  project(e.doc, undefined, { schema: e.schema }).children.filter((c): c is BlockNode => c.kind === "block");

// IMPLEMENTED in packages/editor-core's createTxnLoop. NOT in @zettel/editor. The repair must mint a block,
// `MountHandle` exposes no allocator, and `dispatch` takes caller-minted ops -- so repairing
// from this layer means a SECOND allocator under one peer, which is the exact collision hazard
// a single shared allocator exists to prevent. The session allocator lives in
// packages/editor-core's createTxnLoop; the invariant belongs there or in view-dom's mount,
// applied after every commit and at mount time.
describe("the empty-document invariant", () => {

test("a fresh editor owns exactly one block", () => {
  editor = createEditor({ peer: "seat" }).mount(el);
  expect(modelBlocks(editor)).toHaveLength(1);
});

// WHY THE GESTURE IS NOT DRIVEN HERE. jsdom does not perform a `deleteContentBackward` -- it
// dispatches the event and changes nothing -- so a backspace test in this file passes while the
// defect stands, which makes it exactly the wrong instrument. The GESTURE is gated in real
// Chromium (in a host's e2e suite). What is gated HERE is the invariant itself, reached by
// mounting a document that already has zero blocks: the state a peer's tombstone can produce
// legitimately, and the state the backspace produces accidentally.

const zeroBlockDoc = (): Doc => ({ store: sumTree([]), markOps: [] });

test("mounting a document with zero blocks mints one, so there is always a block to type into", () => {
  editor = createEditor({ peer: "seat", doc: zeroBlockDoc() }).mount(el);
  expect(modelBlocks(editor), "no block was minted for an empty projection").toHaveLength(1);
});

test("text typed into a repaired document is in the model, not only on screen", () => {
  editor = createEditor({ peer: "seat", doc: zeroBlockDoc() }).mount(el);
  editor.type("kept");
  expect(materialize(editor.doc), "the typed text never entered the model").toContain("kept");
});

test("a block feature applies in a repaired document", () => {
  editor = createEditor({ ...kit, peer: "seat", doc: zeroBlockDoc() }).mount(el);
  editor.type("a heading");
  editor.run(setBlockType(defaultBlocks.heading));
  const blocks = modelBlocks(editor);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.blockType, "no block at the caret to turn into a heading").toBe("heading");
});

// The minted block must be REAL -- owned by the model, with an id -- not a shadow the DOM shows
// and the record cannot name. That is the whole difference between this fix and the defect.
test("the minted block is owned by the model, with a live id", () => {
  editor = createEditor({ peer: "seat", doc: zeroBlockDoc() }).mount(el);
  const blocks = modelBlocks(editor);
  expect(blocks[0]!.id, "the minted block has no id, so nothing can name it").toBeTruthy();
  expect(isDeleted(editor.doc, blocks[0]!.id)).toBe(false);
});


// DOES A DELETE THAT EMPTIES THE DOC REACH `commit`, AND DOES THE REPAIR FIRE THERE?
//
// The binary question the browser gates could not settle. `editor.dispatch` goes through the
// loop's `commit` (origin "dispatch") -- the exact seam `repairBlockless` hooks. So if a
// commit-routed delete that empties the doc comes back with a block, the repair works WHEN
// COMMIT IS REACHED, and the remaining defect is that the browser's own delete does not reach
// it. If it comes back empty, the repair is in the wrong place entirely.
test("a commit-routed delete that empties the doc is repaired", async () => {
  const { spliceAt, positionCount, pid } = await import("@zettel/model");
  editor = createEditor({ peer: "seat" }).mount(el);
  editor.type("some content");
  expect(modelBlocks(editor)).toHaveLength(1);

  // Delete EVERYTHING, marker included -- the model-level equivalent of select-all + Backspace.
  editor.dispatch([spliceAt(editor.doc, 0, positionCount(editor.doc), undefined, undefined, undefined, pid("seat", 9000))]);

  expect(modelBlocks(editor), "commit was reached but the repair did not fire").toHaveLength(1);
  editor.type("after");
  expect(materialize(editor.doc)).toContain("after");
});
});
