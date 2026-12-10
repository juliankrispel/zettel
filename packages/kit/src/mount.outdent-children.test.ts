// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, project as proj } from "@zettel/test-islands/bound";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { toggleList } from "./index.js";

// CHARACTERIZATION (not a bug report): the outdent-split slice's final review
// noted, out of scope, that outdenting a TOP-LEVEL list-item that itself OWNS a
// sub-list leaves the sub-list momentarily parented to the now-paragraph -- a
// `paragraph -> list` containment violation the projection's correction layer
// resolves by promoting the sub-list to root. This test PINS that observed
// behavior (built via the real toggleList/Enter/Tab/Shift+Tab gestures, so it's
// mark-parented) so a future change to the correction policy can't silently
// alter this daily gesture's outcome. Shift+Tab and Backspace-at-first-item
// share the same outdentItem() path, so this also characterizes that Backspace.

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const oneBlockDoc = (s: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), s));
const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    return ["  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : ""),
      ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(proj(d) as any, 0);
};
const selectIn = (el: Element, off: number): void => {
  const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const r = document.createRange(); r.setStart(node ?? el, off); r.collapse(true);
  const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r);
};
const fireEnter = (): void => { root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
const fireInsertText = (data: string): void => { root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true })); };
const fireTab = (shift = false): void => { root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, cancelable: true, bubbles: true })); };

// Builds [one > (sub-b)] via real gestures (mark-parented).
const buildItemOwningSubList = (): void => {
  const p = root.querySelector("p")!; selectIn(p, p.textContent!.length);
  handle!.run(toggleList); // "one"
  const li = root.querySelector("li")!; selectIn(li, li.textContent!.length);
  fireEnter(); fireInsertText("sub-b");
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); fireTab(); // nest "sub-b" under "one"
};

test("Shift+Tab outdent of a top-level item that owns a sub-list: item -> root paragraph, child sub-list promoted to a top-level list (correction-resolved)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildItemOwningSubList();
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "sub-b"'
  );

  const oneLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "one")!;
  selectIn(oneLi, 0); // caret at start of "one"
  fireTab(true); // Shift+Tab -- outdent "one"

  // "one" becomes a root paragraph; its former child sub-list can't live under a
  // paragraph (the schema's nesting rule), so the correction layer promotes it to a TOP-LEVEL
  // list rendered AFTER the paragraph. "sub-b" de-nests from grandchild to a
  // top-level bullet -- no text lost, a valid coherent forest.
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  paragraph "one"\n  list\n    list-item "sub-b"'
  );
  expect(probe(handle).escapes()).toBe(0);
  // no content lost: both "one" and "sub-b" survive
  expect(materialize(handle.getDoc())).toContain("one");
  expect(materialize(handle.getDoc())).toContain("sub-b");
});
