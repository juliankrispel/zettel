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
import { doc, marker, text, pid, positionCount, materialize, type Doc } from "@zettel/model";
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

const isBody = (blockType: string): boolean => blockType === "paragraph";

// One rendered block and one the filter hides — the newsprint shape in miniature.
// Distinct agent letters per run (as mount.showblock-caret.test.ts's own `mixed` fixture does):
// `text(startId, s)` allocates one id per CHARACTER starting at `startId.counter`, so
// `text(pid("a",1),"hello")` already consumes a:1..a:5 -- reusing "a" with a low counter for
// the next run (as the brief's own literal `pid("a", 2)` does) collides with "hello"'s own
// second character and corrupts the store's canonical ordering.
const mixed: Doc = doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("m", 0), "marginalia"), text(pid("m", 1), "a thread nobody rendered"),
);

test("fixture: the hidden block really is beyond the rendered space", () => {
  // Prove the fixture before the property: if `mixed` rendered entirely, the fallback offset
  // would be addressable and every assertion below would pass for the wrong reason.
  handle = mount(root, mixed, { agent: "a", showBlock: isBody });
  expect(root.textContent).toContain("hello");
  expect(root.textContent).not.toContain("a thread nobody rendered");
  expect(positionCount(handle.getDoc())).toBeGreaterThan(materialize(handle.getDoc()).indexOf("a thread"));
});

test("with a view filter and no selection, insertText REFUSES by name", () => {
  handle = mount(root, mixed, { agent: "a", showBlock: isBody });
  expect(() => handle!.insertText("X")).toThrow(/no resolvable selection.*filtered subset/i);
  // And it refuses BEFORE committing: the document is untouched.
  expect(materialize(handle.getDoc())).not.toContain("X");
});

test("with NO view filter, the doc-end fallback still inserts — the fix is not a regression", () => {
  handle = mount(root, mixed, { agent: "a" });
  handle.insertText("X");
  expect(materialize(handle.getDoc())).toContain("X");
});
