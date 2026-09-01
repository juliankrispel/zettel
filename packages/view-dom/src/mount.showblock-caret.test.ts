// @vitest-environment jsdom
// `showBlock` (mount's view filter) makes the MODEL's offset space larger than the offset
// space the rendered map can address. `applyExternal`'s caret restore (Task 3's anchor
// snapshot/restore, driven by txn-loop's applyExternal hooks) resolves anchors against the
// MODEL, so it can legitimately land in the gap -- and used to throw there, from
// offsetToDomPoint, which aborted the whole applyExternal call BEFORE `notify()` ran.
//
// The shape that reaches it is the newsprint conversation surface's most ordinary one: the
// caret sits at the end of the body text, which IS the doc end, so `anchorAt` snapshots the
// `doc-end` ref; a peer's write appends a comment thread, a block `isBodyBlock` hides; and
// `doc-end` re-resolves INTO the hidden region. The decoration rendered, the rail did not:
// the throw landed between afterApply and notify, so `subscribe` never fired and the surface
// silently stopped repainting for that turn. Found by M2's Task 11 in real Chromium
// (task-board.md row 29); jsdom sees it too, which is what these tests pin.
import { test, expect, beforeEach, afterEach } from "vitest";
import {
  doc, marker, text, pid, spliceAt, tx, apply, positionCount, materialize,
  type Doc, type Transaction,
} from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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

// The newsprint shape in miniature: one body block the view renders, and a block type it
// deliberately does not. `isBodyBlock` in @zettel/marginalia is the real predicate; the one
// property that matters here is that some top-level block type is filtered OUT.
const isBody = (blockType: string): boolean => blockType === "paragraph";

const bodyOnly: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

// Park a collapsed caret at the very end of `el`'s rendered text -- the position a reader
// who has just finished typing the last word of the document actually holds.
const caretAtEndOf = (el: Element): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) last = n as unknown as Text;
  if (last === null) throw new Error("expected a text node to place the caret in");
  const r = document.createRange();
  r.setStart(last, last.data.length);
  r.collapse(true);
  const s = window.getSelection();
  if (!s) throw new Error("no window Selection available");
  s.removeAllRanges();
  s.addRange(r);
};

const liveCaretOffset = (h: MountHandle): number => {
  const s = window.getSelection();
  if (!s || s.anchorNode === null) throw new Error("no live selection");
  return h.debugResolveDomPoint(s.anchorNode, s.anchorOffset);
};

// A peer appending a whole hidden block (marker + its text) at the doc's end -- exactly what
// `zettel comment` produces for a surface whose showBlock rejects the marginalia type.
const appendHiddenBlock = (base: Doc, counter: number, body: string): Transaction => tx(
  { origin: "remote", agent: "peer" },
  spliceAt(base, positionCount(base), 0, [
    marker(pid("peer", counter), "marginalia"),
    text(pid("peer", counter + 1), body),
  ]),
);

test("an external append into a showBlock-hidden region, with the caret at the visible end, integrates and still fires subscribe", () => {
  handle = mount(root, bodyOnly, { agent: "user", showBlock: isBody });
  const p = root.querySelector("p")!;
  caretAtEndOf(p);
  // The caret IS the doc end: 'hello' occupies offsets 1..5 behind its marker at 0, so the
  // caret sits at 6 === positionCount. That equality is what makes `anchorAt` hand back the
  // `doc-end` ref rather than a position id, and it is the whole precondition of this bug.
  expect(liveCaretOffset(handle)).toBe(6);
  expect(positionCount(handle.getDoc())).toBe(6);

  let notified = 0;
  handle.subscribe(() => { notified++; });

  const remote = appendHiddenBlock(handle.getDoc(), 0, "a comment");
  expect(() => handle!.applyExternal(remote)).not.toThrow();

  // The load-bearing assertion: the repaint ping fired. Before the fix the throw landed
  // between afterApply and notify, so the doc integrated, the DOM re-rendered, and every
  // subscriber -- the rail, the pane -- was skipped for that turn with no error surfaced.
  expect(notified).toBe(1);
  // The peer's write really did land in the model...
  expect(materialize(handle.getDoc())).toContain("a comment");
  // ...and stayed out of the view, which is showBlock's own contract, unchanged by any of
  // this: the caret fix must not smuggle the hidden block onto the screen.
  expect(root.textContent).toBe("hello");
});

test("the restored caret lands on the last VISIBLE position, not the model's doc end", () => {
  handle = mount(root, bodyOnly, { agent: "user", showBlock: isBody });
  caretAtEndOf(root.querySelector("p")!);

  handle.applyExternal(appendHiddenBlock(handle.getDoc(), 0, "a comment"));

  // The model's doc end is now 16 (the appended marker + 9 characters), and offset 16 has no
  // DOM at all. The caret stays where the reader left it -- offset 6, the end of the last
  // rendered block -- which is also, on screen, the exact pixel it already occupied.
  expect(positionCount(handle.getDoc())).toBe(16);
  expect(liveCaretOffset(handle)).toBe(6);
  const s = window.getSelection()!;
  expect(s.isCollapsed).toBe(true);
  expect(root.querySelector("p")!.contains(s.anchorNode)).toBe(true);
});

test("a caret that is already addressable is left exactly alone -- the clamp fires only in the gap", () => {
  // Two body blocks with a hidden block BETWEEN them, and the caret interior to the first.
  // Nothing about this caret is unrenderable, so the restore must behave as it always has:
  // the anchor's own answer, untouched by the nearest-rendered search.
  const mixed: Doc = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("m", 0), "marginalia"), text(pid("m", 1), "note"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  );
  handle = mount(root, mixed, { agent: "user", showBlock: isBody });
  expect(root.textContent).toBe("helloworld");

  const first = root.querySelectorAll("p")[0]!;
  const t = first.firstChild as Text;
  const r = document.createRange();
  r.setStart(t, 2); // 'he|llo' -- model offset 3
  r.collapse(true);
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
  expect(liveCaretOffset(handle)).toBe(3);

  let notified = 0;
  handle.subscribe(() => { notified++; });
  // A peer's insert INSIDE the hidden region, strictly after the caret: the caret's anchored
  // character does not move, so neither does the caret.
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", agent: "peer" }, spliceAt(d, 10, 0, [text(pid("peer", 0), "XY")])));

  expect(notified).toBe(1);
  expect(liveCaretOffset(handle)).toBe(3);
  expect(root.textContent).toBe("helloworld");
});

test("showBlock can hide one block by marker identity and restore it without rebuilding its visible sibling", () => {
  const two: Doc = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "first"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "second"),
  );
  const hidden = new Set(["b:0"]);
  handle = mount(root, two, {
    agent: "user",
    showBlock: (_type, id) => id === undefined || !hidden.has(`${id.agent}:${id.counter}`),
  });
  const first = root.querySelector("p")!;
  caretAtEndOf(first);
  expect(root.textContent).toBe("first");

  hidden.clear();
  handle.refresh();

  expect(root.textContent).toBe("firstsecond");
  expect(root.querySelectorAll("p")[0]).toBe(first);
  expect(root.querySelectorAll("p")[0]!.contains(window.getSelection()!.anchorNode)).toBe(true);
});

test("with no showBlock filter installed the caret still follows the model to the new doc end", () => {
  // The scope pin: the clamp is reachable ONLY through a view filter. With no filter every
  // model offset is renderable by construction, offsetToDomPoint keeps its strictness, and a
  // doc-end caret follows a peer's append exactly as it did before -- byte-identical
  // behaviour to the pre-fix path.
  handle = mount(root, bodyOnly, { agent: "user" });
  caretAtEndOf(root.querySelector("p")!);
  expect(liveCaretOffset(handle)).toBe(6);

  let notified = 0;
  handle.subscribe(() => { notified++; });
  const d = handle.getDoc();
  handle.applyExternal(tx(
    { origin: "remote", agent: "peer" },
    spliceAt(d, positionCount(d), 0, [text(pid("peer", 0), " there")]),
  ));

  expect(notified).toBe(1);
  expect(root.textContent).toBe("hello there");
  expect(liveCaretOffset(handle)).toBe(12); // the model's new doc end, followed, not clamped
});

test("with no filter, an offset the view cannot address stays a loud throw rather than a silent clamp", () => {
  // The other half of the scope pin, and the reason the clamp is gated on `showBlock` at all
  // rather than applied unconditionally: without a filter, the model's offset space and the
  // view's are the SAME space, so an offset outside it is a genuine defect. Clamping it would
  // convert that defect into a caret quietly landing somewhere plausible -- the exact
  // silence-at-a-boundary failure this whole fix exists to remove, reintroduced one layer up.
  handle = mount(root, bodyOnly, { agent: "user" });
  caretAtEndOf(root.querySelector("p")!);
  const snap = handle.debugSnapshotCaretAsAnchor();
  expect(snap).not.toBeNull();

  // A doc the mount has NOT rendered -- restoreCaretFromAnchor's contract explicitly allows a
  // caller mid-transition to hand it a doc version of its choosing, so this is a reachable
  // shape, not a contrived one. The doc-end anchor resolves to 12; the rendered map still
  // addresses only [1,6].
  const d = handle.getDoc();
  const ahead: Doc = apply(d, tx(
    { origin: "remote", agent: "peer" },
    spliceAt(d, positionCount(d), 0, [text(pid("peer", 0), " there")]),
  ));

  expect(() => handle!.debugRestoreCaretFromAnchor(snap!, ahead)).toThrow(/offset 12 maps to no block/);
});
