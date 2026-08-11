// @vitest-environment jsdom
//
// UNCONSTRUCTIBILITY (spec gate 3). The claim is not "writes are refused" but "there is nothing
// to write into": no node in this subtree is editable, so a keystroke has nowhere to land.
// Asserted by walking the produced DOM, never by trusting a flag.
//
// Fixture note: the brief's `emptyDoc`/`apply`/`splice` do not exist under those names in
// @zettel/model. The real constructors -- confirmed against packages/editor-core/src/
// store.docat.test.ts's working fixture idiom -- are `doc`, `marker`, `text`, `pid`. A `Doc`
// is built directly from a marker + text run rather than derived by applying an op to an empty
// doc, since there is no `emptyDoc`/`apply` pair to do that with.
import { test, expect } from "vitest";
import { renderScrub } from "./scrub-render.ts";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { MARGINALIA } from "@zettel/marginalia";

const docWithText = (t: string): Doc =>
  doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), t));

// A record carrying a comment thread: the raw `marginalia` region block, the same shape
// `zettel read` and the live mount both skip over via `isBodyBlock` (fix round 1, Important-2).
const docWithMarginalia = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "body text"),
  marker(pid("seed", 10), MARGINALIA), text(pid("seed", 11), "thread region content"),
);

test("the scrub subtree contains no LIVE contenteditable node, at any depth", () => {
  // Fix round 1, Minor-3 (elevated): matching bare `[contenteditable]` would also match
  // `contenteditable="false"` (render.ts:79 puts that on task-list checkboxes), so a fixture
  // with a task list would fail this gate for the wrong reason. `[contenteditable="true"]` is
  // the value that actually promises an editable node.
  const into = document.createElement("div");
  renderScrub(docWithText("hello"), into);
  expect(into.querySelectorAll('[contenteditable="true"]').length).toBe(0);
  expect(into.getAttribute("contenteditable")).not.toBe("true");
});

// Fix round 1, Important-1: `renderScrub` must strip a PRE-EXISTING `contenteditable="true"` off
// its own target, not merely never add one -- the real call site (main.ts) reuses `#editor`,
// which the live mount just made editable a moment before scrub tore it down, and
// `Editor.destroy()` does not clear the attribute itself. A fresh `<div>` (the fixture the
// original version of this test used) never carried the attribute in the first place, so that
// version of this gate passed VACUOUSLY -- it could never have caught the attribute surviving.
test("the scrub subtree strips a pre-existing contenteditable=\"true\" off its own host", () => {
  const into = document.createElement("div");
  into.setAttribute("contenteditable", "true");
  renderScrub(docWithText("hello"), into);
  expect(into.getAttribute("contenteditable")).not.toBe("true");
  expect(into.hasAttribute("contenteditable")).toBe(false);
});

test("the scrub subtree renders the document's text", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("hello"), into);
  expect(into.textContent).toContain("hello");
});

test("rendering twice replaces rather than appends", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("one"), into);
  renderScrub(docWithText("two"), into);
  expect(into.textContent).toContain("two");
  expect(into.textContent).not.toContain("one");
});

// Fix round 1, Important-2: the comment-region block (and its thread islands) must be hidden
// from the past exactly as it is hidden from the present (`showBlock: isBodyBlock`, boot.ts) --
// otherwise the time machine appends a region no reader of the live surface ever sees, and
// inflates the fade denominator (scrub-fade.ts's `totalBlocks`) with blocks nobody asked about.
test("the marginalia region is hidden from the past, exactly as the live mount hides it", () => {
  const into = document.createElement("div");
  renderScrub(docWithMarginalia(), into);
  expect(into.textContent).toContain("body text");
  expect(into.textContent).not.toContain("thread region content");
});
