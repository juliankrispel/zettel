// @vitest-environment jsdom
// Row 28. `insertText`'s no-selection fallback is positionCount(doc) — the WHOLE document,
// including blocks a view filter deliberately does not render — so under `showBlock` it hands
// offsetToDomPoint an offset with no DOM and the editor throws instead of doing something
// defensible. The fix is not to clamp: a content guess becomes a permanent, attributed fact in an
// append-only record, where a misplaced sentence cannot be edited away, only annotated. So the
// content path REFUSES and the caret path (dispatch's selection snapshot) clamps.
//
// `handle.type` does not exist on `MountHandle` -- `insertText` is the real name (mount.ts's
// returned object assigns `insertText: (text) => loop.runExclusive(() => rootBinding.insertText(text))`
// at mount.ts:2646; the `editor.type()` the doc comment above `insertText` refers to is
// `@zettel/editor`'s DX façade, which itself delegates to THIS `insertText`, not a `type` method
// on this interface). Confirmed by reading `MountHandle` (mount.ts:51-172) and the returned
// object literal (mount.ts:2600-2670): no `type` identifier appears anywhere on either.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, spliceAt, positionCount, materialize, type Doc } from "@zettel/model";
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

const isBody = (blockType: string): boolean => blockType === "paragraph";

// Park a collapsed caret at the very end of `el`'s rendered text (copied from
// mount.showblock-caret.test.ts's own helper of the same name) -- used below only to READ OFF
// the last addressable offset via liveCaretOffset, then the selection is cleared again so
// dispatch sees no resolvable selection, same as the refusal test above.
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

// One rendered block and one the filter hides — a hidden-block host shape in miniature.
// Distinct peer letters per run (as mount.showblock-caret.test.ts's own `mixed` fixture does):
// `text(startId, s)` allocates one id per CHARACTER starting at `startId.counter`, so
// `text(pid("a",1),"hello")` already consumes a:1..a:5 -- reusing "a" with a low counter for
// the next run (as the brief's own literal `pid("a", 2)` does) collides with "hello"'s own
// second character and corrupts the store's canonical ordering.
const mixed: Doc = doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("m", 0), "aside"), text(pid("m", 1), "a thread nobody rendered"),
);

test("fixture: the hidden block really is beyond the rendered space", () => {
  // Prove the fixture before the property: if `mixed` rendered entirely, the fallback offset
  // would be addressable and every assertion below would pass for the wrong reason.
  handle = mount(root, mixed, { peer: "a", showBlock: isBody });
  expect(root.textContent).toContain("hello");
  expect(root.textContent).not.toContain("a thread nobody rendered");
  expect(positionCount(handle.getDoc())).toBeGreaterThan(materialize(handle.getDoc()).indexOf("a thread"));
});

test("with a view filter and no selection, insertText REFUSES by name", () => {
  handle = mount(root, mixed, { peer: "a", showBlock: isBody });
  expect(() => handle!.insertText("X")).toThrow(/no resolvable selection.*filtered subset/i);
  // And it refuses BEFORE committing: the document is untouched.
  expect(materialize(handle.getDoc())).not.toContain("X");
});

test("with NO view filter, the doc-end fallback still inserts — the fix is not a regression", () => {
  handle = mount(root, mixed, { peer: "a" });
  handle.insertText("X");
  expect(materialize(handle.getDoc())).toContain("X");
});

// The other half of the split, uncovered by the tests above (which only exercise
// `insertText`'s content-refuses path): `dispatch`'s fallback is a SELECTION snapshot, not
// content, so with a view filter and no resolvable selection it must CLAMP via
// `nearestRenderedOffset` instead of refusing -- and, unlike `insertText`, it must not throw at
// all, because a caller dispatching a structural op has no way to "set a selection first" the
// way a typist does.
test("with a view filter and no selection, dispatch CLAMPS to the nearest addressable offset — a caret guess, not content", () => {
  handle = mount(root, mixed, { peer: "a", showBlock: isBody });

  // Read off the last addressable offset via the SAME infra the caret tests use (caret-at-end +
  // debugResolveDomPoint), then clear the selection again -- this is "no resolvable selection",
  // not "a selection that happens to equal the fallback".
  caretAtEndOf(root.querySelector("p")!);
  const lastAddressableOffset = liveCaretOffset(handle);
  expect(lastAddressableOffset).toBe(6); // marker(0) + "hello"(1..5) -- the end of the ONE rendered block
  window.getSelection()!.removeAllRanges();

  // Fixture check, prove-before-property: the raw doc end genuinely sits PAST the last
  // addressable offset. Without this, a fixture where the two coincide would pass every
  // assertion below for free and gate nothing.
  const before = handle.getDoc();
  expect(positionCount(before)).toBeGreaterThan(lastAddressableOffset);

  // A structural op landing in the HIDDEN region (same shape `appendHiddenBlock` uses in
  // mount.showblock-caret.test.ts) -- what the op does is irrelevant to this fallback, only
  // that dispatch has no resolvable selection to snapshot before committing it.
  expect(() => handle!.dispatch(spliceAt(before, positionCount(before), 0, [text(pid("z", 0), "Q")]))).not.toThrow();

  // The resulting live selection sits at the last RENDERED offset (6), not the new, larger raw
  // doc end (32) -- the clamp, not the refusal, and not a stale unclamped offset either.
  expect(positionCount(handle.getDoc())).toBe(32);
  expect(liveCaretOffset(handle)).toBe(lastAddressableOffset);
});
