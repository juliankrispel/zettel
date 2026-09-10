import { replyBlocksFromDoc } from "./reply-doc.ts";
// @vitest-environment jsdom
// tools/newsprint/web/composer-doors.test.ts
//
// THE COMPOSER END of "every door into the surface is bounded by the surface's vocabulary".
//
// packages/view-dom/src/mount.capabilities.test.ts proves the structural doors CAN be shut. This file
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
// WHY MOST OF THE LISTS BELOW ARE BUILT THROUGH THE EDITOR API rather than by typing "- one":
// this file predates Task 10, written when the composer's block vocabulary was still empty
// (`REPLY_FEATURES.blocks`) and the "- " input rule was declined, so the characters stayed
// literal and `editor.toggleList()` was the only route to a pre-state at all. That vocabulary is
// open now (Task 10) -- the fixtures below are left as they are because they were never ABOUT
// the input rule, only about what Tab/paste/Enter do once a list or a blockquote already
// exists. The one test that IS about the newly-open trigger is
// "R-3 survives the vocabulary opening", at the bottom of this file.
import { beforeEach, test, expect } from "vitest";
import { createComposer } from "./composer.ts";
import { REPLY_FEATURES, DOCUMENT_FEATURES, capabilitiesFor, resetSurfaceRegistry, surfaceAt } from "./surfaces.ts";
import { handleVocabularyKeydown } from "./input-rules-wiring.ts";
import { project } from "@zettel/projection";
import { fromDoc, serialize } from "@zettel/markdown";
import { createAllocator, type Doc } from "@zettel/model";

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

test("pasting a flat Markdown list converts inside the composer", () => {
  const { input, editor } = mounted();
  caretAtEndOf(input.querySelector("p")!);

  firePaste(input, "- one\n- two");

  expect(forestShape(editor.doc)).toBe('root\n  list\n    list-item "one"\n    list-item "two"');
  expect(nestingDepthOf(editor.doc)).toBe(1);
});

test("pasted heading Markdown enters the composer's reply vocabulary", () => {
  const { input, editor } = mounted();
  caretAtEndOf(input.querySelector("p")!);

  firePaste(input, "# Title");

  expect(forestShape(editor.doc)).toBe('root\n  heading "Title"');
  expect(input.querySelector("h1")?.textContent).toBe("Title");
});

test("pasted image Markdown becomes a figure in the composer", () => {
  const { input, editor } = mounted();
  caretAtEndOf(input.querySelector("p")!);
  const markdown = `![diagram](assets/${"a".repeat(64)}.png)`;

  firePaste(input, markdown);

  expect(replyBlocksFromDoc(editor.doc)).toMatchObject([{ kind: "image", asset: `assets/${"a".repeat(64)}.png`, alt: "diagram" }]);
  expect(input.querySelector("img")).not.toBeNull();
});

test("pasted nested Markdown cannot bypass the composer's flat reply vocabulary", () => {
  const { input, editor } = mounted();
  caretAtEndOf(input.querySelector("p")!);

  firePaste(input, "- parent\n  - child");

  expect(input.querySelector("ul")).toBeNull();
  expect(nestingDepthOf(editor.doc)).toBe(0);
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

test("the derivation is real: reply capabilities shut unsupported structure, document capabilities shut none", () => {
  // The ruling's shape, asserted where it lives. If `capabilitiesFor` ever stopped deriving and
  // started returning literals, the document surface would be the one that broke -- and it does
  // not mount with capabilities at all, so nothing else in this repo would notice.
  expect(capabilitiesFor(REPLY_FEATURES)).toEqual({
    indent: false,
    inheritBlockContextOnPaste: false,
    inheritQuoteContextOnSplit: false,
    markdownHeadings: true,
    markdownImages: true,
    nestedMarkdown: false,
  });
  expect(capabilitiesFor(DOCUMENT_FEATURES)).toEqual({
    indent: true,
    inheritBlockContextOnPaste: true,
    inheritQuoteContextOnSplit: true,
    markdownHeadings: true,
    markdownImages: true,
    nestedMarkdown: true,
  });
});

// TASK 10'S OWN PROOF, at the layer above it. Task 9's gate is exercised by every test above
// through `editor.toggleList()` -- an API call the surface's OWN vocabulary never mediates, so
// none of those tests could tell a `blocks` set that is empty from one that is open; they would
// read identically either way. This test is the one that can: it reaches the list through the
// REAL typed trigger (`handleVocabularyKeydown`, wired the way `main.ts` wires it for a live
// keystroke, scoped here to the composer's own input), which `permits()` in
// input-rules-wiring.ts declines outright while `REPLY_FEATURES.blocks` is empty. The
// `converted` assertion below is the fixture that makes this test mean something: if it fails,
// the vocabulary never opened and the Tab assertion after it is vacuous.
test("R-3 survives the vocabulary opening: a typed '- ' still cannot be Tab-nested", () => {
  const { input, editor } = mounted();
  // A seat distinct from the composer's own fresh opaque agent -- ids from two different seats
  // never collide regardless of counter, so this need not be the SAME allocator the composer's
  // editor mints from (production's `main.ts` uses one; this fixture only needs one that is safe).
  const alloc = createAllocator("test-vocab-open", 900);
  const deps = { editor: () => editor as typeof editor | undefined, alloc, composing: () => false, features: REPLY_FEATURES };

  editor.type("-");
  const converted = handleVocabularyKeydown(new KeyboardEvent("keydown", { key: " ", cancelable: true }), deps);
  expect(converted, "fixture: REPLY_FEATURES must actually grant `list` now, or nothing below proves R-3").toBe(true);
  editor.type("one");
  caretAtEndOf(input.querySelector("li")!);
  fireEnter(input);
  editor.type("two");

  const flat = 'root\n  list\n    list-item "one"\n    list-item "two"';
  expect(forestShape(editor.doc), "fixture: a flat two-item list, built through the real typed trigger").toBe(flat);
  // A flat `list > list-item` chain is already depth 1 by `nestingDepthOf`'s own count (see the
  // "Tab in the composer" test above, which asserts this same 1 as its POST-Tab, still-flat
  // value); a genuinely nested list would read 2 (`list > list-item > list > list-item`).
  const flatDepth = nestingDepthOf(editor.doc);
  expect(flatDepth, "fixture: this codebase's depth convention counts the flat chain as 1").toBe(1);

  const items = input.querySelectorAll("li");
  caretIn(items[1]!, 1);
  pressTab(input);

  expect(nestingDepthOf(editor.doc), "granting `list` must not re-grant indent").toBe(flatDepth);
  expect(forestShape(editor.doc)).toBe(flat);
});
