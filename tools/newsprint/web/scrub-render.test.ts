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

const docWithText = (t: string): Doc =>
  doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), t));

test("the scrub subtree contains no contenteditable node, at any depth", () => {
  const into = document.createElement("div");
  renderScrub(docWithText("hello"), into);
  expect(into.querySelectorAll("[contenteditable]").length).toBe(0);
  expect(into.getAttribute("contenteditable")).toBeNull();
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
