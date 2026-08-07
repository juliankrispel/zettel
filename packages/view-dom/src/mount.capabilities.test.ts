// @vitest-environment jsdom
//
// EVERY DOOR INTO THE SURFACE IS BOUNDED BY THE SURFACE'S VOCABULARY.
//
// A refusal must never fire on something the surface itself helped the author build. Two
// gestures in this file can manufacture PARENTED structure -- Tab (nesting a list item under
// its sibling) and paste (inheriting the caret's block context into every pasted block) -- and
// a consumer whose format cannot keep a parent must be able to close BOTH. They are two
// options because they are two doors: neither guard has ever closed the other, which is what
// the mutation proof in the task report demonstrates.
//
// The DEFAULT half of this file matters as much as the gated half: `capabilities` absent (or
// any single field absent) must be byte-identical to the behaviour every existing caller
// already has. The document surface passes nothing.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountCapabilities, type MountHandle } from "./mount.js";

// Id-agnostic structural dump of the projected forest: blockType + own text, nested
// (the same shape mount.list-indent.test.ts / mount.backspace.test.ts use).
const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

// A 2-item FLAT list, field-parented -- the pre-state a Tab would nest.
//
// COUNTERS ARE SPACED BY 10 ON PURPOSE. A text run occupies `text.length` CONSECUTIVE counters
// (its startId plus the implicit ids of each following character), so packing markers at
// consecutive counters after a multi-character run collides their ids with that run's interior
// positions -- and the result is not a loud failure but a silently wrong edit (a typed character
// splicing after the wrong position, in the wrong block). Cost of learning this the hard way
// while writing this file: one debugging detour. mount.blockquote.test.ts's own fixture spaces
// its counters for exactly this reason.
const twoItemListDoc = () =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "one"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)),
    text(pid("a", 11), "two"),
  );

// A blockquote holding one paragraph -- the caret context that makes paste's SECOND branch fire
// (a paragraph whose parent is a blockquote). It needs no Tab to reach.
const quotedParagraphDoc = () =>
  doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
    text(pid("q", 2), "quoted"),
  );

// A LEAF blockquote (text of its own, no child blocks) -- paste's THIRD branch: pasted lines
// become paragraphs parented to the blockquote MARKER itself.
const leafQuoteDoc = () => doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"));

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

const mountWith = (d: ReturnType<typeof twoItemListDoc>, capabilities?: MountCapabilities): MountHandle =>
  mount(root, d, capabilities === undefined ? {} : { capabilities });

const caretIn = (selector: string, index: number, charOffset: number): void => {
  const el = root.querySelectorAll(selector)[index] as HTMLElement;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode() as Text | null;
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

// Returns the event, so a test can read `defaultPrevented` -- the difference between "declined"
// and "swallowed" is not visible in the doc, and it is exactly what house law is about here.
const fireTab = (shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};

// Clipboard text arrives on `dataTransfer` with `data` null, as a real browser delivers it;
// jsdom's DataTransfer is not constructible, so the property is defined onto the event (the
// same shape mount.paste.test.ts uses).
const firePaste = (clipboard: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => (type === "text/plain" ? clipboard : "") },
  });
  root.dispatchEvent(event);
};

// ---------------------------------------------------------------- door 1: Tab / Shift+Tab

test("capabilities.indent=false makes Tab inert, and Shift+Tab with it", () => {
  handle = mountWith(twoItemListDoc(), { indent: false });
  const before = forestShape(handle.getDoc());
  expect(before).toBe('root\n  list\n    list-item "one"\n    list-item "two"');

  caretIn("li", 1, 1); // caret in "two" -- its previous sibling "one" is a ready-made indent target
  fireTab();
  expect(forestShape(handle.getDoc()), "Tab must not indent").toBe(before);

  // Now the OUTDENT half, from a state where an outdent would have something to do if the
  // gesture were live at all: "two" is still a top-level item, so Shift+Tab on the document
  // surface unlists it (a real, observable structural change). One option, one gesture pair.
  fireTab(true);
  expect(forestShape(handle.getDoc()), "one option, one gesture pair").toBe(before);
});

test("a declined Tab is NOT preventDefault()ed -- absence refuses, it never substitutes", () => {
  handle = mountWith(twoItemListDoc(), { indent: false });
  caretIn("li", 1, 1);
  // The branch that OWNS a gesture preventDefaults it. A branch that has DECLINED owns nothing:
  // swallowing the keystroke would trap focus in an editor that offers Tab no meaning at all.
  expect(fireTab().defaultPrevented, "a declined Tab must reach the browser").toBe(false);
  expect(fireTab(true).defaultPrevented, "and so must a declined Shift+Tab").toBe(false);
  expect(handle.escapes()).toBe(0);
  expect(handle.bailed()).toBe(0);
});

test("capabilities.indent defaults to true -- every existing caller is unchanged", () => {
  handle = mountWith(twoItemListDoc()); // no capabilities passed AT ALL
  const before = forestShape(handle.getDoc());

  caretIn("li", 1, 1);
  const e = fireTab();
  expect(forestShape(handle.getDoc()), "the document surface still indents").not.toBe(before);
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "two"',
  );
  expect(e.defaultPrevented, "and the owning branch still swallows the gesture").toBe(true);

  // AND Shift+Tab is live too -- without this the gated test's Shift+Tab assertion would be
  // vacuous (a gesture that does nothing by default proves nothing when it does nothing under
  // a guard). Same caret, one level back out.
  caretIn("li", 1, 1);
  fireTab(true);
  expect(forestShape(handle.getDoc()), "the document surface still outdents").toBe(before);
});

test("capabilities present but `indent` absent is still today's behaviour -- a field, not a table", () => {
  // The two doors are independent in BOTH directions: closing the paste door must not quietly
  // close Tab as well.
  handle = mountWith(twoItemListDoc(), { inheritBlockContextOnPaste: false });
  caretIn("li", 1, 1);
  fireTab();
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "two"',
  );
});

// ---------------------------------------------------------------- door 2: paste context

test("inheritBlockContextOnPaste=false keeps pasted blocks flat inside a blockquote", () => {
  handle = mountWith(quotedParagraphDoc(), { inheritBlockContextOnPaste: false });
  caretIn("blockquote > p", 0, "quoted".length);
  firePaste("\none\ntwo");

  // Every pasted block is a ROOT paragraph -- no parent inherited from the blockquote.
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n  paragraph "one"\n  paragraph "two"',
  );
  expect(root.querySelectorAll("blockquote > p")).toHaveLength(1);
  expect(handle.escapes()).toBe(0);
});

test("inheritBlockContextOnPaste=false: a LEAF blockquote does not adopt the pasted lines either", () => {
  handle = mountWith(leafQuoteDoc(), { inheritBlockContextOnPaste: false });
  caretIn("blockquote", 0, "quoted".length);
  firePaste("\none\ntwo");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote "quoted"\n  paragraph "one"\n  paragraph "two"',
  );
});

test("inheritBlockContextOnPaste defaults to true -- the document surface still inherits", () => {
  handle = mountWith(quotedParagraphDoc()); // no capabilities passed AT ALL
  caretIn("blockquote > p", 0, "quoted".length);
  firePaste("\none\ntwo");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "one"\n    paragraph "two"',
  );
  expect(root.querySelectorAll("blockquote > p")).toHaveLength(3);
});

test("capabilities present but `inheritBlockContextOnPaste` absent is still today's behaviour", () => {
  // The mirror of the Tab-side independence check: closing the indent door must not quietly
  // close paste's context fold as well.
  handle = mountWith(quotedParagraphDoc(), { indent: false });
  caretIn("blockquote > p", 0, "quoted".length);
  firePaste("\none\ntwo");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "one"\n    paragraph "two"',
  );
});

test("inheritBlockContextOnPaste=false leaves a flat paste in a plain paragraph untouched", () => {
  // The option removes an INHERITED PARENT and nothing else -- the paste itself, its line
  // splitting and its single-undo-unit shape are unaffected.
  handle = mountWith(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello")), {
    inheritBlockContextOnPaste: false,
  });
  caretIn("p", 0, 5);
  firePaste("\none\ntwo");

  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello", "one", "two"]);
  handle.undo();
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello"]);
});
