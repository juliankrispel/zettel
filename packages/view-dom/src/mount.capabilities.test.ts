// @vitest-environment jsdom
//
// EVERY DOOR INTO THE SURFACE IS BOUNDED BY THE SURFACE'S VOCABULARY.
//
// A refusal must never fire on something the surface itself helped the author build. THREE
// gestures in this file can manufacture PARENTED structure -- Tab (nesting a list item under its
// sibling), paste (inheriting the caret's block context into every pasted block) and Enter (whose
// split fold turns a leaf blockquote into a container of paragraphs) -- and a consumer whose
// format cannot keep a parent must be able to close ALL THREE. Paste is a capability; Tab and
// Enter are the keymap: a surface leaves Tab and Shift-Tab out, and `splitInQuote` and
// `splitQuote` out of its Enter commands. Closing one door has never closed another's.
//
// The DEFAULT half of this file matters as much as the gated half: `capabilities` absent (or
// any single field absent) must be byte-identical to the behaviour every existing caller
// already has. The document surface passes nothing.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountCapabilities, type MountHandle } from "./mount.js";
import { keymap, type Keymap } from "./commands.js";
import { defaultBindings, defaultKeys, leaveQuote, splitInDetails, splitListItem } from "./default-keys.js";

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

// TWO-child containers, so a caret can sit in the MIDDLE of one rather than at its end. Every
// other fixture here puts the caret at the end of a single-child container, which is the one
// position where fold-off placement happens to look right -- see the two cost tests at the
// bottom of this file.
const twoParagraphQuoteDoc = () =>
  doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
    text(pid("q", 2), "aaa"),
    marker(pid("q", 10), "paragraph", {}, pid("q", 0)),
    text(pid("q", 11), "bbb"),
  );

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

const mountWith = (d: ReturnType<typeof twoItemListDoc>, capabilities?: MountCapabilities, keys?: readonly Keymap[]): MountHandle =>
  mount(root, d, { ...(capabilities === undefined ? {} : { capabilities }), ...(keys === undefined ? {} : { keys }) });

// The default keys without Tab and Shift-Tab: a surface that cannot nest.
const noTab: readonly Keymap[] = [keymap({ ...defaultBindings, Tab: [], "Shift-Tab": [] })];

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

// Enter, and the typing that follows it -- the newly split block is EMPTY, and an empty block is
// invisible in `forestShape`, so every split test here types into it to make the result legible.
const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};
const fireInsertText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

// Clipboard text arrives on `dataTransfer` with `data` null, as a real browser delivers it;
// jsdom's DataTransfer is not constructible, so the property is defined onto the event (the
// same shape mount.paste.test.ts uses).
const firePaste = (clipboard: string, html = ""): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => (type === "text/plain" ? clipboard : type === "text/html" ? html : "") },
  });
  root.dispatchEvent(event);
};

// ---------------------------------------------------------------- door 1: Tab / Shift+Tab

test("a keymap without Tab makes Tab inert, and Shift+Tab with it", () => {
  handle = mountWith(twoItemListDoc(), undefined, noTab);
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

test("an unbound Tab is NOT preventDefault()ed -- absence refuses, it never substitutes", () => {
  handle = mountWith(twoItemListDoc(), undefined, noTab);
  caretIn("li", 1, 1);
  // The branch that OWNS a gesture preventDefaults it. A branch that has DECLINED owns nothing:
  // swallowing the keystroke would trap focus in an editor that offers Tab no meaning at all.
  expect(fireTab().defaultPrevented, "a declined Tab must reach the browser").toBe(false);
  expect(fireTab(true).defaultPrevented, "and so must a declined Shift+Tab").toBe(false);
  expect(handle.escapes()).toBe(0);
  expect(handle.bailed()).toBe(0);
});

test("the default keys indent -- every existing caller is unchanged", () => {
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

test("an explicitly TRUE capabilities object is today's behaviour on all three doors", () => {
  // Cheap insurance, added in round 1. Every guard is spelled `=== false` / `!== false`, which
  // makes an explicit `true` take the identical path to an absent field -- so nothing else here
  // exercises it, and a future guard rewritten as `=== true` / truthiness would pass every other
  // test in this file while silently gating a caller that opted IN.
  const allTrue = { inheritBlockContextOnPaste: true };
  handle = mountWith(twoItemListDoc(), allTrue);
  caretIn("li", 1, 1);
  expect(fireTab().defaultPrevented).toBe(true);
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "two"',
  );

  handle.destroy();
  root.replaceChildren();
  handle = mountWith(quotedParagraphDoc(), allTrue);
  caretIn("blockquote > p", 0, "quoted".length);
  firePaste("\none\ntwo");
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "one"\n    paragraph "two"',
  );

  // And the default keys still fold the quote.
  handle.destroy();
  root.replaceChildren();
  handle = mountWith(leafQuoteDoc(), allTrue);
  caretIn("blockquote", 0, "quoted".length);
  fireEnter();
  fireInsertText("more");
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "more"',
  );
});

test("closing the paste door leaves Tab live", () => {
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

test("closing the Tab door leaves paste's context fold", () => {
  // The mirror of the Tab-side independence check: closing the indent door must not quietly
  // close paste's context fold as well.
  handle = mountWith(quotedParagraphDoc(), undefined, noTab);
  caretIn("blockquote > p", 0, "quoted".length);
  firePaste("\none\ntwo");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "one"\n    paragraph "two"',
  );
});

// ------------------------------------------------- the cost of door 2, pinned rather than remembered

// THE DISCLOSED COST, WITH ITS REAL SIZE. Turning the fold off does not merely change a pasted
// block's KIND -- with the caret in the MIDDLE of a container it also changes where the paste
// appears. The model is untouched (`materialize` is byte-identical with the fold on and off: the
// content still lands at the caret in position space), but a ROOT-parented block cannot be
// rendered inside a container, so the projection hoists it out and it shows up AFTER the whole
// list/quote. What the author sees, and what `fromDoc` serializes, both follow the projection.
//
// These two tests exist because the round-1 review found that every other paste test here puts
// the caret at the END of a SINGLE-child container -- the one position where the hoisted block
// lands exactly where it would have anyway, so the cost was invisible. Not a regression today
// (no reply surface has lists or quotes until Task 10); reachable the day it does.
test("COST: fold off, caret MID-list -- pasted lines render after the whole list, not at the caret", () => {
  handle = mountWith(twoItemListDoc(), { inheritBlockContextOnPaste: false });
  caretIn("li", 0, "one".length); // end of item ONE, with item "two" still below it
  firePaste("\nX\nY");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n  paragraph "X"\n  paragraph "Y"',
  );
  // The MODEL still holds the paste at the caret -- this is a projection effect, not a lost or
  // relocated edit. Identical to the fold-on materialization asserted below.
  expect(materialize(handle.getDoc())).toBe("  one X Y two");
});

test("COST is the fold's, not the paste's: the SAME caret with the fold ON keeps them in place", () => {
  // The control. Without it the test above would read as "paste is broken mid-list" rather than
  // "this option costs this much", and the two are not the same claim.
  handle = mountWith(twoItemListDoc());
  caretIn("li", 0, "one".length);
  firePaste("\nX\nY");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "X"\n    list-item "Y"\n    list-item "two"',
  );
  expect(materialize(handle.getDoc())).toBe("  one X Y two");
});

test("COST: fold off, caret MID-blockquote -- pasted lines render below the quote", () => {
  handle = mountWith(twoParagraphQuoteDoc(), { inheritBlockContextOnPaste: false });
  caretIn("blockquote > p", 0, "aaa".length); // end of the FIRST of two quoted paragraphs
  firePaste("\nX\nY");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "aaa"\n    paragraph "bbb"\n  paragraph "X"\n  paragraph "Y"',
  );
  expect(materialize(handle.getDoc())).toBe("  aaa X Y bbb");
});

// ---------------------------------------------- door 3: Enter, a keymap that leaves quotes flat
//
// Enter's structure comes from the keymap. A surface that cannot keep a quote passes the default
// keys with `splitInQuote` and `splitQuote` left out of Enter. `splitListItem` stays: Enter in a
// FLAT list item makes another FLAT list item, which builds only what the surface already holds.
// `leaveQuote` stays too: it removes structure rather than building any.
const flatQuotes = [keymap({ ...defaultKeys[0]!.bindings, Enter: [splitListItem, leaveQuote, splitInDetails] })];
const mountFlat = (d: ReturnType<typeof twoItemListDoc>): MountHandle => mount(root, d, { keys: flatQuotes });

test("a keymap that leaves quotes flat: Enter in a LEAF blockquote does not build a container quote", () => {
  handle = mountFlat(leafQuoteDoc());
  caretIn("blockquote", 0, "quoted".length);
  fireEnter();
  fireInsertText("more");

  // The un-gated shape is `blockquote > paragraph "quoted", paragraph "more"` -- see the default
  // test below, and mount.blockquote.test.ts's first test, which asserts it on the document
  // surface. Here every block is top level.
  expect(forestShape(handle.getDoc())).toBe('root\n  blockquote "quoted"\n  paragraph "more"');
  expect(root.querySelectorAll("blockquote > p")).toHaveLength(0);
  expect(handle.escapes()).toBe(0);
});

test("a keymap that leaves quotes flat: a quoted PARAGRAPH does not get a quoted sibling either", () => {
  // A reply surface cannot build this pre-state itself, but it can be SEEDED with one (the
  // in-turn editor imports a saved reply's markdown), so it is reachable.
  handle = mountFlat(quotedParagraphDoc());
  caretIn("blockquote > p", 0, "quoted".length);
  fireEnter();
  fireInsertText("more");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n  paragraph "more"',
  );
  expect(root.querySelectorAll("blockquote > p")).toHaveLength(1);
});

test("the list-item split STAYS LIVE with a keymap that leaves quotes flat", () => {
  handle = mountFlat(twoItemListDoc());
  caretIn("li", 1, "two".length);
  fireEnter();
  fireInsertText("three");

  // A THIRD flat sibling -- not a root paragraph hoisted out below the list.
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n    list-item "three"',
  );
  expect(root.querySelectorAll("li")).toHaveLength(3);
});

test("the default keys fold a quote -- the document surface still folds", () => {
  handle = mountWith(leafQuoteDoc()); // no keys passed AT ALL
  caretIn("blockquote", 0, "quoted".length);
  fireEnter();
  fireInsertText("more");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "more"',
  );
  expect(root.querySelectorAll("blockquote > p")).toHaveLength(2);
});

test("closing the other two doors leaves Enter's quote fold to the keys", () => {
  // Closing the other two doors must not quietly close this one.
  handle = mountWith(leafQuoteDoc(), { inheritBlockContextOnPaste: false }, noTab);
  caretIn("blockquote", 0, "quoted".length);
  fireEnter();
  fireInsertText("more");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n    paragraph "more"',
  );
});

// `leaveQuote` stays in the flat keymap. It is `turnInto(marker, "paragraph")` + `indent(marker,
// "root")`: it REMOVES structure, so it cannot be a door, and leaving it out is not free -- an
// empty blockquote left standing is exported by `from-doc.ts`'s blockquote case (which, unlike its
// paragraph case, has no empty-inline drop) as a literal `"> "` line the author never typed.
// Reachable with no vocabulary at all: quote an empty paragraph from the toolbar, change your
// mind, press Enter.

test("the EMPTY-LEAF-QUOTE exit stays live with a keymap that leaves quotes flat", () => {
  handle = mountFlat(doc(marker(pid("q", 0), "blockquote")));
  caretIn("blockquote", 0, 0);
  fireEnter();
  fireInsertText("outside");

  // The quote's OWN marker became the root paragraph -- no quote is left behind to export.
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "outside"');
  expect(root.querySelectorAll("blockquote")).toHaveLength(0);
});

test("the EMPTY-QUOTED-PARAGRAPH exit stays live with it too", () => {
  handle = mountFlat(
    doc(
      marker(pid("q", 0), "blockquote"),
      marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
      text(pid("q", 2), "quoted"),
      marker(pid("q", 20), "paragraph", {}, pid("q", 0)), // empty second line, the "let me out" caret
    ),
  );
  caretIn("blockquote > p", 1, 0);
  fireEnter();
  fireInsertText("outside");

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n  paragraph "outside"',
  );
});

test("CONTROL: both exits are byte-identical with the default keys -- the flat keymap changes nothing here", () => {
  // Without this pair the two tests above would still pass if the exit had been re-implemented
  // differently in the flat keymap; this says it IS the default one.
  handle = mountWith(doc(marker(pid("q", 0), "blockquote")));
  caretIn("blockquote", 0, 0);
  fireEnter();
  fireInsertText("outside");
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "outside"');

  handle.destroy();
  root.replaceChildren();
  handle = mountWith(
    doc(
      marker(pid("q", 0), "blockquote"),
      marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
      text(pid("q", 2), "quoted"),
      marker(pid("q", 20), "paragraph", {}, pid("q", 0)),
    ),
  );
  caretIn("blockquote > p", 1, 0);
  fireEnter();
  fireInsertText("outside");
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  blockquote\n    paragraph "quoted"\n  paragraph "outside"',
  );
});

// ---------------------------------------------------------------- the three markdown fields
// Each closes a rich paste that carries what it names, HTML or markdown alike: the whole paste
// lands as its plain text instead. A rich paste without it is untouched.
const pastedWith = (capabilities: MountCapabilities, plain: string, html = ""): string => {
  handle = mountWith(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x")), capabilities);
  caretIn("p", 0, 1);
  firePaste(plain, html);
  const shape = forestShape(handle.getDoc());
  handle.destroy();
  handle = undefined;
  return shape;
};

test("markdownHeadings=false: an HTML or markdown paste holding a heading lands as its plain text", () => {
  const closed = { markdownHeadings: false };
  expect(pastedWith(closed, "T\nb", "<h1>T</h1><p><b>b</b></p>")).toBe('root\n  paragraph "xT"\n  paragraph "b"');
  expect(pastedWith(closed, "# T\n\n**b**")).toBe('root\n  paragraph "x# T"\n  paragraph\n  paragraph "**b**"');
  // Without a heading the same field leaves a rich paste rich: it lands as a block.
  expect(pastedWith(closed, "b", "<p><b>b</b></p>")).toBe('root\n  paragraph "x"\n  paragraph "b"');
});

const ASSET = `assets/${"a".repeat(64)}.png`;
test("markdownImages=false: an HTML or markdown paste holding an image lands as its plain text", () => {
  const closed = { markdownImages: false };
  expect(pastedWith(closed, "a\npic", `<p>a</p><img src="${ASSET}" alt="pic">`)).toBe('root\n  paragraph "xa"\n  paragraph "pic"');
  expect(pastedWith(closed, `a\n\n![pic](${ASSET})`)).toBe(`root\n  paragraph "xa"\n  paragraph\n  paragraph "![pic](${ASSET})"`);
});

test("nestedMarkdown=false: an HTML or markdown paste holding a nested list lands as its plain text", () => {
  const closed = { nestedMarkdown: false };
  expect(pastedWith(closed, "a\nb", "<ul><li>a<ul><li>b</li></ul></li></ul>")).toBe('root\n  paragraph "xa"\n  paragraph "b"');
  expect(pastedWith(closed, "- a\n  - b")).toBe('root\n  paragraph "x- a"\n  paragraph "  - b"');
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
