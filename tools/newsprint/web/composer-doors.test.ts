// @vitest-environment jsdom
// tools/newsprint/web/composer-doors.test.ts
//
// THE COMPOSER END of "every door into the surface is bounded by the surface's vocabulary".
//
// packages/view-dom/src/mount.capabilities.test.ts proves the three doors CAN be shut. This file
// proves THIS surface shuts them -- that a composer editor really is born through
// `createReplyEditor`, which derives the capabilities from `REPLY_FEATURES`. Deleting the single
// `capabilities:` line from `reply-editor.ts` (the composer has none of its own -- that is the
// point of the constructor) leaves view-dom entirely green; only these tests and the in-turn
// editor's go red.
//
// The gestures here are driven through the composer's REAL mounted editor, reached the way the
// toolbar and the keybinding router reach it (`surfaceAt(...).editor()`) rather than through a
// handle this test invented. A structure built any other way would prove nothing about the
// surface an author actually types into.
//
// WHY THE LIST IS BUILT THROUGH THE EDITOR API rather than by typing "- one": the composer's
// block vocabulary is still empty (`REPLY_FEATURES.blocks`), so the "- " input rule is declined
// and the characters stay literal. That is Task 10's business. This task's business is that the
// Tab door is already shut when that vocabulary opens -- so the fixture reaches the pre-state by
// the one route available today, and the GESTURE under test is still the real keydown.
import { beforeEach, test, expect } from "vitest";
import { createComposer } from "./composer.ts";
import { REPLY_FEATURES, DOCUMENT_FEATURES, capabilitiesFor, resetSurfaceRegistry, surfaceAt } from "./surfaces.ts";
import { project } from "@zettel/projection";
import { fromDoc, serialize } from "@zettel/markdown";
import type { Doc } from "@zettel/model";

beforeEach(() => {
  document.body.replaceChildren();
  resetSurfaceRegistry();
});

const mounted = () => {
  const c = createComposer({ onSend: () => {} });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  const input = c.el.querySelector<HTMLElement>(".composer-input")!;
  const editor = surfaceAt(input)!.editor()!;
  return { c, input, editor };
};

// Id-agnostic structural dump of the projected forest -- the only view that can tell a FLAT list
// from a NESTED one (a flattened string cannot).
const forestShape = (d: Doc): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

// The deepest chain of block containers in the projected forest, root excluded. 0 = every block
// is top level. A nested list is >= 2 (list > list-item > list).
const nestingDepthOf = (d: Doc): number => {
  const walk = (n: any): number => {
    const kids = (n.children ?? []) as any[];
    return kids.length === 0 ? 0 : 1 + Math.max(...kids.map(walk));
  };
  return Math.max(0, walk(project(d) as any) - 1);
};

const caretAtEndOf = (el: Element): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode() as Text | null;
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, t.data.length);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const caretIn = (el: Element, charOffset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode() as Text | null;
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, charOffset);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const pressTab = (host: HTMLElement, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true });
  host.dispatchEvent(e);
  return e;
};

const firePaste = (host: HTMLElement, clipboard: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => (type === "text/plain" ? clipboard : "") },
  });
  host.dispatchEvent(event);
};

const fireEnter = (host: HTMLElement): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};

// A 2-item FLAT list in the composer: exactly the pre-state one Tab turns into a nested list on
// any surface that permits it.
const buildTwoItemList = (input: HTMLElement, editor: ReturnType<typeof mounted>["editor"]): void => {
  editor.type("one");
  caretAtEndOf(input.querySelector("p")!);
  editor.toggleList();
  caretAtEndOf(input.querySelector("li")!);
  fireEnter(input);
  editor.type("two");
};

test("Tab in the composer does not build a nested list", () => {
  const { input, editor } = mounted();
  buildTwoItemList(input, editor);
  expect(forestShape(editor.doc), "fixture: a flat two-item list").toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"',
  );

  const items = input.querySelectorAll("li");
  expect(items).toHaveLength(2);
  caretIn(items[1]!, 1); // caret in "two" -- its previous sibling "one" is a ready-made target
  pressTab(input);

  expect(nestingDepthOf(editor.doc), "the composer must not be able to build what Send would refuse").toBe(1);
  expect(forestShape(editor.doc)).toBe('root\n  list\n    list-item "one"\n    list-item "two"');
});

test("Shift+Tab in the composer is declined with it -- one option, one gesture pair", () => {
  const { input, editor } = mounted();
  buildTwoItemList(input, editor);
  const before = forestShape(editor.doc);
  // The same labelled precondition its sibling above carries. Without it, anything that broke
  // the FIXTURE (the second item is built by pressing Enter) reddened this test by crashing on
  // an undefined `items[1]`, which reports "cannot read properties of undefined" where it means
  // "the composer could not build a two-item list at all".
  expect(before, "fixture: a flat two-item list").toBe('root\n  list\n    list-item "one"\n    list-item "two"');

  const items = input.querySelectorAll("li");
  caretIn(items[1]!, 1);
  const e = pressTab(input, true);

  expect(forestShape(editor.doc)).toBe(before);
  // And the declined gesture is NOT swallowed: Tab still moves focus out of a composer that
  // offers it no meaning. Absence refuses; it never substitutes.
  expect(e.defaultPrevented).toBe(false);
});

test("pasting two lines inside a blockquote does not parent them to it", () => {
  const { input, editor } = mounted();
  editor.type("quoted");
  caretAtEndOf(input.querySelector("p")!);
  // `setBlockType` is an API call, not a gesture -- the vocabulary that would let an AUTHOR type
  // "> " is Task 10's. The door being tested is paste's, and it opens the same way either way.
  editor.setBlockType("blockquote");
  const quote = input.querySelector("blockquote")!;
  caretAtEndOf(quote);

  firePaste(input, "\none\ntwo");

  // Every block is top level: the blockquote adopted nothing.
  expect(forestShape(editor.doc)).toBe(
    'root\n  blockquote "quoted"\n  paragraph "one"\n  paragraph "two"',
  );
  expect(nestingDepthOf(editor.doc)).toBe(0);
  expect(input.querySelectorAll("blockquote > p")).toHaveLength(0);
});

test("Enter in a composer blockquote does not normalize it into a container of paragraphs", () => {
  // DOOR 3. Ungated, this Enter produces `blockquote > paragraph "quoted", paragraph "more"` --
  // out of the flat reply vocabulary, and `fromDoc` then serializes that shape destructively
  // (docs/blockquote-serialization-finding.md). The composer must not be able to build it.
  const { input, editor } = mounted();
  editor.type("quoted");
  caretAtEndOf(input.querySelector("p")!);
  // An API call, not a gesture: the vocabulary that lets an AUTHOR type "> " is Task 10's. The
  // door being tested is Enter's, and it opens the same way either way.
  editor.setBlockType("blockquote");
  caretAtEndOf(input.querySelector("blockquote")!);

  fireEnter(input);
  editor.type("more");

  expect(forestShape(editor.doc)).toBe('root\n  blockquote "quoted"\n  paragraph "more"');
  expect(nestingDepthOf(editor.doc)).toBe(0);
  expect(input.querySelectorAll("blockquote > p")).toHaveLength(0);
});

test("but Enter still continues a FLAT list in the composer -- the split fold is gated in part", () => {
  // The asymmetry, asserted on the real surface rather than only in view-dom. `buildTwoItemList`
  // above already reaches its second item through this very branch, so if the gate took the
  // `list-item` branch with it, that fixture -- and every Tab test in this file -- would collapse
  // into something else. This test says so out loud instead of leaving it implicit.
  const { input, editor } = mounted();
  buildTwoItemList(input, editor);
  caretAtEndOf(input.querySelectorAll("li")[1]!);

  fireEnter(input);
  editor.type("three");

  expect(forestShape(editor.doc)).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n    list-item "three"',
  );
  expect(nestingDepthOf(editor.doc), "flat, and still a list").toBe(1);
});

test("an abandoned empty quote leaves no stray '> ' in the markdown -- the exit is not gated", () => {
  // REACHABLE TODAY, with no block vocabulary at all: the floating toolbar's quote button acts on
  // an EMPTY paragraph, the author changes their mind, and presses Enter. The first cut of door 3
  // gated that exit along with the rest of its branch, which left the empty quote standing -- and
  // `from-doc.ts`'s blockquote case has no empty-inline drop (its paragraph case does), so
  // `serialize` wrote a literal "> " line into the markdown `onSend` hands the writer.
  const { input, editor } = mounted();
  caretAtEndOf(input.querySelector("p")!);
  editor.setBlockType("blockquote");
  caretAtEndOf(input.querySelector("blockquote")!);

  fireEnter(input);
  editor.type("plain text");

  // MARKDOWN FIRST, deliberately: it is the consequential claim (this string is what `onSend`
  // hands the writer), and asserting the forest first would hide it behind a structural diff.
  expect(serialize(fromDoc(editor.doc)).trimEnd(), "no line the author never typed").toBe("plain text");
  expect(forestShape(editor.doc)).toBe('root\n  paragraph "plain text"');
});

test("the derivation is real: REPLY_FEATURES shuts all three doors, DOCUMENT_FEATURES shuts none", () => {
  // The ruling's shape, asserted where it lives. If `capabilitiesFor` ever stopped deriving and
  // started returning literals, the document surface would be the one that broke -- and it does
  // not mount with capabilities at all, so nothing else in this repo would notice.
  expect(capabilitiesFor(REPLY_FEATURES)).toEqual({
    indent: false,
    inheritBlockContextOnPaste: false,
    inheritQuoteContextOnSplit: false,
  });
  expect(capabilitiesFor(DOCUMENT_FEATURES)).toEqual({
    indent: true,
    inheritBlockContextOnPaste: true,
    inheritQuoteContextOnSplit: true,
  });
});
