// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { materialize } from "@zettel/model";
import { kit } from "@zettel/kit";
import { createEditor } from "./index.js";

// Probe 3 (userland): a block handle (blockHandleAt/resolveBlockHandle) minted
// through the PUBLIC editor façade must survive a real edit elsewhere (stay
// {exact:true}, position tracking the edit), and must report {exact:false}
// -- not null, not a throw -- once a real merge gesture kills the block it
// pointed at. Both gestures are dispatched as real DOM events (beforeinput),
// the same way view-dom's mount.input.test.ts / the kit's mount.backspace.test.ts
// drive Enter/Backspace, so this exercises the actual input pipeline, not a
// shortcut through the model layer.

let el: HTMLElement;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { el.remove(); });

// Places a collapsed caret `charOffset` characters into `container`'s
// rendered text (walking its text nodes), mirroring the selectIn/domPointAt
// helpers the kit's mount.backspace.test.ts uses to drive real gestures.
const selectAt = (container: HTMLElement, charOffset: number): void => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    if (remaining <= t.data.length) {
      const r = document.createRange();
      r.setStart(t, remaining);
      r.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    remaining -= t.data.length;
    last = t;
    node = walker.nextNode();
  }
  if (last === null) throw new Error("selectAt: container has no text node");
  const r = document.createRange();
  r.setStart(last, last.data.length);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};

const fireBeforeInput = (root: HTMLElement, inputType: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true }));
};

test("Probe 3 -- blockHandleAt/resolveBlockHandle: handle survives an edit elsewhere, dies (exact:false) on a real merge; head-of-doc offset has no handle", () => {
  const e = createEditor(kit);
  e.mount(el);

  // Head-block null case FIRST, before any edit: offset 0 is the very first
  // content position in ANY doc -- by blockAt's own contract (sumtree.ts:
  // "if (offset <= 0) return null") nothing is EVER strictly before it, so
  // it can never carry a preceding-marker handle. The façade always seeds a
  // leading marker AT position 0 (not before it), so there is no façade
  // offset that could produce anything else here -- this is the "implicit
  // head block" the brief calls out, tested directly against the real
  // mounted editor rather than a hand-built Doc.
  expect(e.blockHandleAt(0)).toBeNull();

  // Build two blocks: "one" (block 1), Enter (real insertParagraph
  // beforeinput -- mirrors mount.input.test.ts's Enter test), "two" (block 2).
  e.type("one");
  fireBeforeInput(el, "insertParagraph");
  e.type("two");

  const ps = el.querySelectorAll("p");
  expect(ps.length).toBe(2);
  expect(ps[0]!.textContent).toBe("one");
  expect(ps[1]!.textContent).toBe("two");

  // Ground the offset inside block 2 against the doc's own materialize
  // output (marker positions render as a literal space, 1:1 with store
  // offsets -- see block-link.test.ts in @zettel/model) rather than
  // guessing a magic number.
  const before = materialize(e.doc);
  const twoAt = before.indexOf("two");
  expect(twoAt).toBeGreaterThan(0);
  const offsetInBlock2 = twoAt + 1; // one char into "two" -- genuinely inside block 2

  const h = e.blockHandleAt(offsetInBlock2);
  expect(typeof h).toBe("string");

  // Edit elsewhere: insert into block 1, well away from block 2's marker.
  selectAt(ps[0]!, 1); // caret between 'o' and 'n' of "one"
  e.type("X");
  expect(materialize(e.doc)).toBe(before.slice(0, 2) + "X" + before.slice(2));

  // The handle is block 2's MARKER id (blockHandleAt resolves `offsetInBlock2`
  // to its nearest preceding marker) -- so resolveBlockHandle tracks that
  // marker's own live offset, which is exactly one position before "two"
  // renders (a marker is a literal space in materialize's output).
  const afterEdit = materialize(e.doc);
  const twoAtAfterEdit = afterEdit.indexOf("two");
  const r1 = e.resolveBlockHandle(h!);
  expect(r1).toEqual({ position: twoAtAfterEdit - 1, exact: true }); // block 2's marker, shifted right by the insert width

  // Merge block 2 away: Backspace at block 2's content start. For a plain
  // (non-list) block this is an ordinary deleteContentBackward whose deleted
  // position IS the block's own marker (mount.ts's structural-Backspace branch
  // only fires for list-items; a plain paragraph's content-start Backspace
  // falls straight through onInput's generic delete path -- input.ts's plain
  // spliceAt -- which removes the marker, exactly as @zettel/model's own
  // block-link.test.ts "merge/delete" row exercises: deleting a block's marker
  // yields resolveBlock {exact:false} at the collapse point).
  selectAt(el.querySelectorAll("p")[1]!, 0); // content-start of block 2
  fireBeforeInput(el, "deleteContentBackward");

  expect(el.querySelectorAll("p").length).toBe(1); // block 2's marker is gone -- merged into block 1
  const r2 = e.resolveBlockHandle(h!);
  expect(r2).not.toBeNull();
  expect(r2!.exact).toBe(false); // the block died, but the handle still knows where
});
