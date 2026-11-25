// @vitest-environment jsdom
// M2.5 Task 9 — Enter means a LINE inside a fence, and only the empty last line
// means "let me out". Shape A (Task 0): a fence is one block holding its own
// newlines, so a split here would cut one code block into two.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const fenceDoc = (body: string, trailing?: string) => {
  const runs = [marker(pid("a", 0), "code"), text(pid("a", 1), body)];
  // A sibling AFTER the fence, because a fence at the very end of the document
  // is the one case where getting the exit wrong still looks right.
  if (trailing !== undefined) {
    runs.push(marker(pid("a", 500), "paragraph"), text(pid("a", 501), trailing));
  }
  return doc(...runs);
};

const caretAt = (modelOffset: number): void => {
  let seen = 0;
  for (const block of Array.from(root.children)) {
    seen += 1; // the block's own marker
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      const t = n as unknown as Text;
      if (modelOffset <= seen + t.data.length) {
        const r = document.createRange();
        r.setStart(t, modelOffset - seen);
        r.collapse(true);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
      seen += t.data.length;
      n = walker.nextNode();
    }
  }
  throw new Error(`no DOM point for offset ${modelOffset}`);
};

const press = (inputType: "insertParagraph" | "insertLineBreak"): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true }));
};

test("Enter inside a fence adds a line to THAT block, it does not split it in two", () => {
  handle = mount(root, fenceDoc("ab", "after"), { agent: "v" });
  caretAt(2); // between "a" and "b"
  press("insertParagraph");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
  // Still ONE code block — the whole point of shape A.
  const tree = project(handle.getDoc());
  expect(tree.children.filter((b) => b.blockType === "code")).toHaveLength(1);
  expect(root.querySelectorAll("pre")).toHaveLength(1);
});

test("Shift+Enter inside a fence does the same thing", () => {
  handle = mount(root, fenceDoc("ab", "after"), { agent: "v" });
  caretAt(2);
  press("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(" a\nb after");
});

test("Enter at the end of a fence whose last line has CONTENT just adds a line", () => {
  handle = mount(root, fenceDoc("ab", "after"), { agent: "v" });
  caretAt(3); // after "b"
  press("insertParagraph");
  expect(materialize(handle.getDoc())).toBe(" ab\n after");
  expect(project(handle.getDoc()).children.filter((b) => b.blockType === "code")).toHaveLength(1);
});

test("Enter on the EMPTY last line of a fence leaves the fence", () => {
  // "a\n" with the caret at the very end: the author is standing on an empty
  // last line, which is the one gesture that means "let me out".
  handle = mount(root, fenceDoc("a\n", "after"), { agent: "v" });
  caretAt(3); // after the "\n"
  press("insertParagraph");
  const d = handle.getDoc();
  // The empty line is GONE and a new paragraph stands after the fence.
  expect(materialize(d)).toBe(" a  after");
  const tree = project(d);
  expect(tree.children.map((b) => b.blockType)).toEqual(["code", "paragraph", "paragraph"]);
  expect(root.querySelectorAll("pre")).toHaveLength(1);
  expect(root.querySelector("pre")!.textContent).toBe("a");
});

test("the exit puts the caret in the new paragraph, not back in the fence", () => {
  handle = mount(root, fenceDoc("a\n", "after"), { agent: "v" });
  caretAt(3);
  press("insertParagraph");
  const sel = handle.selectionOffsets()!;
  expect(sel.from).toBe(sel.to);
  expect(sel.from).toBe(3); // [0]=code marker, [1]="a", [2]=new paragraph marker, content at 3
});

test("a fence at the very END of the document exits the same way", () => {
  handle = mount(root, fenceDoc("a\n"), { agent: "v" });
  caretAt(3);
  press("insertParagraph");
  expect(project(handle.getDoc()).children.map((b) => b.blockType)).toEqual(["code", "paragraph"]);
});

test("Enter in a PARAGRAPH still splits — the fence rule did not leak", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")), { agent: "v" });
  caretAt(2);
  press("insertParagraph");
  expect(project(handle.getDoc()).children.map((b) => b.blockType)).toEqual(["paragraph", "paragraph"]);
});

test("Shift+Enter in a paragraph is still refused, as it always was", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")), { agent: "v" });
  caretAt(2);
  const before = materialize(handle.getDoc());
  press("insertLineBreak");
  expect(materialize(handle.getDoc())).toBe(before);
});
