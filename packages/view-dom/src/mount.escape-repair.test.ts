// @vitest-environment jsdom
//
// THE BACKSTOP: A REMOVAL THE MODEL DID NOT SANCTION IS PUT BACK.
//
// Three fixes tried to enumerate the gestures that can strand this editor — a paragraph guard, a
// type-widened guard, and both are blind to a held modifier because every keydown guard in
// mount.ts reads `!e.metaKey && !e.ctrlKey && !e.altKey`. The set to enumerate is block types
// times modifiers, plus paste, drag, spellcheck and every inputType a browser declines to
// announce. It is unbounded.
//
// So this gates the INVARIANT instead of the gestures, and it does it the bluntest way there is:
// rip an owned element out of the DOM by hand — which is precisely what the browser does, minus
// the gesture — and require that it comes back with the caret in it.
//
// If this test can be made to pass by a keydown guard, it is testing the wrong thing: nothing here
// presses a key.
import { test, expect, beforeEach, afterEach } from "vitest";
import { applyOp, doc, marker, text, pid, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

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

/** MutationObserver callbacks are microtasks; let them run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("an owned block torn out of the DOM is restored from the model", async () => {
  handle = mount(root, doc(marker(pid("a", 0), "heading"), text(pid("a", 1), "A headline")));
  const before = root.querySelector("h1")!;
  expect(before).not.toBeNull();

  before.remove(); // exactly what WebKit does on a Backspace it never announced
  expect(root.querySelector("h1"), "precondition: the element really left").toBeNull();

  await settle();
  expect(root.querySelector("h1"), "the model still holds this block, so the DOM must too").not.toBeNull();
  expect(root.querySelector("h1")!.textContent).toBe("A headline");
});

test("the last block of a document cannot be taken away", async () => {
  handle = mount(root, doc(marker(pid("only", 0), "paragraph")));
  root.firstElementChild!.remove();
  await settle();
  expect(root.querySelectorAll("[data-z]").length,
    "a host with no owned block is one a keystroke can land in without the model seeing it").toBe(1);
});

// A list whose own marker was deleted (a peer deleted the list) keeps its items, drawn inside a
// shadow element: an <ol> with no data-z of its own. Its blocks are its children.
const strandedList = (): Doc => applyOp(doc(
  marker(pid("l", 0), "ordered-list"),
  marker(pid("a", 1), "list-item", {}, pid("l", 0)), text(pid("a", 2), "first"),
  marker(pid("a", 3), "list-item", {}, pid("l", 0)), text(pid("a", 4), "second"),
), { op: "splice", deleteIds: [pid("l", 0)], livenessId: pid("t", 900) });

for (const [how, opts] of [["ungrouped", {}], ["grouped", { groups: { size: 2 } }]] as const) {

  test(`${how}, the last blocks cannot be taken away by taking the shadow that holds them`, async () => {
    handle = mount(root, strandedList(), opts);
    const shadow = root.querySelector("[data-z-shadow]")!;
    expect(shadow, "precondition: the stranded items are drawn in a shadow").not.toBeNull();
    shadow.remove();
    await settle();
    expect(root.querySelectorAll("[data-z]").length,
      "a host with no owned block is one a keystroke can land in without the model seeing it").toBe(2);
  });

  test(`${how}, a block taken from inside a shadow is a partial removal, left to the next reconcile`, async () => {
    handle = mount(root, strandedList(), opts);
    root.querySelector('[data-z="a:3"]')!.remove();
    await settle();
    expect(root.querySelectorAll("[data-z]").length,
      "the shadow still holds a block to type into, so the backstop must stand down").toBe(1);
  });
}

// Restoring the elements keeps the editor ALIVE; restoring the caret keeps it USABLE. Measured
// before this was added: typing after a bare re-render committed transactions whose text landed
// nowhere, and the document read back "#·" while a whole sentence had been typed.
test("the caret returns to the block that was taken", async () => {
  handle = mount(root, doc(marker(pid("a", 0), "heading"), text(pid("a", 1), "A headline")));
  root.firstElementChild!.remove();
  await settle();

  const selection = document.getSelection()!;
  expect(selection.rangeCount, "no caret at all means the next keystroke is homeless").toBeGreaterThan(0);
  const anchor = selection.anchorNode!;
  expect(root.contains(anchor), "the caret must be inside the editor, not parked on the host").toBe(true);
  expect(anchor === root, "a caret on the bare host is what left the record reading '#·'").toBe(false);
});

// WHAT THE BACKSTOP DELIBERATELY DOES NOT DO, stated so the narrowness reads as a decision
// rather than a gap someone "fixes" later.
//
// A PARTIAL removal is left alone. Two wider rules were tried first — "an owned element was
// removed", then "...and the model still holds its marker" — and both repaired against the model
// rather than for it, because blocks are legitimately removed all the time (undo, a peer's
// transaction, a migration that replaces them) and a marker can be live in the store while the
// projection has stopped rendering it. On reading-migration.test.ts the repair and the reconcile
// took turns undoing each other until the event loop starved: a 0.7s gate stopped finishing.
//
// The document still has somewhere to type after a partial removal, and the next reconcile
// corrects it. Losing the LAST block is the only state that costs a person their editor.
test("a partial removal is left to the next reconcile, not fought over", async () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "two")));
  expect(root.querySelectorAll("[data-z]").length).toBe(2);

  root.lastElementChild!.remove();
  await settle();

  expect(root.querySelectorAll("[data-z]").length,
    "the host still has a block to type into, so the backstop must stand down").toBe(1);
});
