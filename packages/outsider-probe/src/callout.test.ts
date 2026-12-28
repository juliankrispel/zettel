// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { fromHtml, markAt, project, toggleMark, type Editor } from "@zettel/editor";
import { kit, marks as defaultMarks } from "@zettel/kit";
import { highlightDef } from "./definitions.js";
import { doc, marker, pid, text } from "@zettel/editor/testing";
import { callout, createCalloutEditor, flipTone, highlight } from "./index.js";
import { caret, drawn, firePaste, input, press, select, shape, type } from "./harness.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

const start = (): Editor => {
  editor = createCalloutEditor({ peer: "me" }).mount(el);
  return editor;
};
const ed = (): Editor => editor!;
const TONE = "info".length; // the tone button's label is text in the aside, before the block's own

// One callout reading `s`, typed into the empty paragraph and turned with Mod-Shift-c.
const calloutOf = async (s: string): Promise<void> => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, s);
  await press(el, "c", { mod: true, shift: true });
};

test("the views extend the default schema: callout is allowed at the top level and highlight is a mark", () => {
  start();
  expect(ed().schema.data.root).toContain("callout");
  expect(ed().schema.block("callout")?.contains).toEqual(["paragraph", "list", "ordered-list"]);
  expect(ed().schema.mark("highlight")).toEqual({ kind: "mark", name: "highlight", expands: true, value: "string" });
});

test("a test starts from a document built by hand", () => {
  // FINDING: the builders cannot give a block an attribute: `marker`'s third argument is not where
  // `tone` is read from, so a starting state with a tone still has to be clicked or pasted.
  editor = createCalloutEditor({ peer: "me", doc: doc(marker(pid("a", 0), "callout"), text(pid("a", 1), "hello")) }).mount(el);
  expect(shape(ed())).toBe('callout "hello"');
  expect(el.querySelector("aside")!.dataset["tone"]).toBe("info");
});

test("Mod-Shift-w flips the tone from the callout's own text and from a paragraph inside it, one undo step each", async () => {
  await calloutOf("hello");
  await press(el, "w", { mod: true, shift: true });
  expect(shape(ed())).toBe('callout[tone=warn] "hello"');
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  type(el, "inside");
  await press(el, "w", { mod: true, shift: true });
  expect(shape(ed())).toBe('callout[tone=info] "hello"\n  paragraph "inside"');
  ed().undo();
  expect(shape(ed())).toBe('callout[tone=warn] "hello"\n  paragraph "inside"');
});

test("Mod-Shift-w outside a callout is not claimed", async () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "plain");
  expect(ed().run(flipTone)).toBe(false);
});

test("Mod-Shift-c turns a paragraph into a callout drawn as an aside, and back", async () => {
  await calloutOf("hello");
  expect(shape(ed())).toBe('callout "hello"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello</aside>');
  await press(el, "c", { mod: true, shift: true });
  expect(shape(ed())).toBe('paragraph "hello"');
  expect(drawn(el)).toBe("<p>hello</p>");
});

test("the tone button sets the tone attribute as one undo step", async () => {
  await calloutOf("hello");
  // SURPRISE: core does not make a block view's own control non-editable (it does for an
  // island's element and an inline object's); the view must set contenteditable=false itself.
  expect(el.querySelector("button.callout-tone")!.closest('[contenteditable="false"]')).toBeNull();
  el.querySelector<HTMLButtonElement>("button.callout-tone")!.click();
  expect(shape(ed())).toBe('callout[tone=warn] "hello"');
  expect(el.querySelector("aside")!.dataset["tone"]).toBe("warn");
  ed().undo();
  expect(shape(ed())).toBe('callout "hello"');
});

// Yet a caret inside the editable label is read as a place in the block's text: no corruption.
// It is the gap the button sits in, so the text lands at the start of the block's text, just after
// the button (it landed at the end until 2026-12-22, when a range ending in the button deleted it).
test("typing with the caret inside the tone button's label writes into the callout's text, not the label", async () => {
  await calloutOf("hello");
  caret(el.querySelector("button")!, 2);
  type(el, "x");
  expect([shape(ed()), drawn(el)]).toEqual(['callout "xhello"', '<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>xhello</aside>']);
});

test("Enter in the callout's own text makes a paragraph inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 2);
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "he"\n  paragraph "llo"');
});

test("Enter at the end of a paragraph inside a callout makes another paragraph inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 2);
  await press(el, "Enter");
  caret(el.querySelector("aside p")!, 3);
  await press(el, "Enter");
  type(el, "x");
  expect(shape(ed())).toBe('callout "he"\n  paragraph "llo"\n  paragraph "x"');
});

test("Enter in an empty last paragraph of a callout leaves the callout", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph');
  await press(el, "Enter");
  type(el, "out");
  expect(shape(ed())).toBe('callout "hello"\nparagraph "out"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello</aside><p>out</p>');
});

test("Backspace at the start of an empty callout turns it back into a paragraph", async () => {
  await calloutOf("");
  expect(shape(ed())).toBe("callout");
  const aside = el.querySelector("aside")!;
  window.getSelection()!.setBaseAndExtent(aside, 1, aside, 1); // after the tone button
  expect(ed().selectionOffsets()).toEqual({ from: 1, to: 1 });
  await press(el, "Backspace");
  expect(shape(ed())).toBe("paragraph");
});

test("Enter in an empty callout with nothing inside turns it into a paragraph", async () => {
  await calloutOf("");
  const aside = el.querySelector("aside")!;
  window.getSelection()!.setBaseAndExtent(aside, 1, aside, 1); // after the tone button
  await press(el, "Enter");
  type(el, "x");
  expect(shape(ed())).toBe('paragraph "x"');
});

test("a list typed inside a callout stays inside it", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  type(el, "- one");
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"');
});

// A callout "hello" holding a list with items "one" and "two", the caret at the end of "two".
const calloutWithList = async (): Promise<void> => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  type(el, "- one");
  await press(el, "Enter");
  type(el, "two");
};

test("Enter on an empty list item inside a callout makes it a paragraph inside the callout", async () => {
  await calloutWithList();
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"\n    list-item "two"');
  await press(el, "Enter");
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"\n    list-item "two"\n  paragraph');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello<ul><li>one</li><li>two</li></ul><p><br></p></aside>');
});

test("Shift-Tab on a list item inside a callout makes it a paragraph inside the callout", async () => {
  await calloutWithList();
  await press(el, "Tab", { shift: true });
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"\n  paragraph "two"');
});

test("Backspace at the start of the first list item inside a callout makes it a paragraph inside the callout, the rest of the list after it", async () => {
  await calloutWithList();
  caret(el.querySelector("aside li")!, 0);
  await press(el, "Backspace");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph "one"\n  list\n    list-item "two"');
});

test("Backspace at the start of a first list item with a sub-list inside a callout keeps the sub-list in the callout", async () => {
  await calloutWithList();
  await press(el, "Tab");
  expect(shape(ed())).toBe('callout "hello"\n  list\n    list-item "one"\n      list\n        list-item "two"');
  caret(el.querySelector("aside li")!, 0);
  await press(el, "Backspace");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph "one"\n  list\n    list-item "two"');
});

test("Shift-Tab on a list item with a heading inside, in a callout, changes nothing: a callout cannot hold a heading", async () => {
  const C = pid("c", 0), L = pid("l", 0), I = pid("i", 0), H = pid("h", 0);
  editor = createCalloutEditor({ peer: "me", doc: doc(
    marker(C, "callout"), text(pid("c", 1), "hi"),
    marker(L, "list", {}, C),
    marker(I, "list-item", {}, L), text(pid("i", 1), "one"),
    marker(H, "heading", {}, I), text(pid("h", 1), "h"),
  ) }).mount(el);
  const before = shape(ed());
  caret(el.querySelector("aside li")!, 1);
  await press(el, "Tab", { shift: true });
  expect(shape(ed())).toBe(before);
});

test("Enter in an empty paragraph that is not the callout's last makes another paragraph after it, inside the callout", async () => {
  await calloutOf("hello");
  caret(el.querySelector("aside")!, TONE + 5);
  await press(el, "Enter");
  type(el, "a");
  await press(el, "Enter");
  type(el, "b");
  caret(el.querySelector("aside p")!, 1);
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph "a"\n  paragraph\n  paragraph "b"');
  await press(el, "Enter");
  expect(shape(ed())).toBe('callout "hello"\n  paragraph "a"\n  paragraph\n  paragraph\n  paragraph "b"');
  expect(drawn(el)).toBe('<aside class="callout" data-tone="info"><button type="button" class="callout-tone">info</button>hello<p>a</p><p><br></p><p><br></p><p>b</p></aside>');
});

// SURPRISE: markdownTyping's block triggers turn the callout itself; the callout is gone.
test("`# ` typed at the start of an empty callout's own text turns the callout into a heading", async () => {
  await calloutOf("");
  caret(el.querySelector("aside")!, TONE);
  type(el, "# x");
  expect(shape(ed())).toBe('heading "x"');
});

test("Mod-Shift-h highlights the selection, and again removes it", async () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "hello world");
  select(el.querySelector("p")!, 6, 11);
  await press(el, "h", { mod: true, shift: true });
  expect(drawn(el)).toBe('<p>hello <mark data-color="yellow">world</mark></p>');
  select(el.querySelector("p")!, 6, 11);
  await press(el, "h", { mod: true, shift: true });
  expect(drawn(el)).toBe("<p>hello world</p>");
});

test("toggleMark with a value replaces another value, and removes its own; markAt reads it", () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "hello world");
  const read = (): string | undefined => { let v: string | undefined; ed().run((s) => { v = markAt(s, highlightDef); return null; }); return v; };
  select(el.querySelector("p")!, 6, 11);
  ed().run(toggleMark(highlightDef, "yellow"));
  select(el.querySelector("p")!, 6, 11);
  expect(read()).toBe("yellow");
  ed().run(toggleMark(highlightDef, "green"));
  expect(drawn(el)).toBe('<p>hello <mark data-color="green">world</mark></p>');
  select(el.querySelector("p")!, 4, 11);
  expect(read()).toBeUndefined();
  select(el.querySelector("p")!, 6, 11);
  ed().run(toggleMark(highlightDef, "green"));
  expect(drawn(el)).toBe("<p>hello world</p>");
});

test("markAt reads a plain mark over a range and at a cursor it was armed at", () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "hello");
  const read = (): boolean => { let v = false; ed().run((s) => { v = markAt(s, defaultMarks.bold); return null; }); return v; };
  select(el.querySelector("p")!, 0, 5);
  expect(read()).toBe(false);
  ed().run(toggleMark(defaultMarks.bold));
  select(el.querySelector("p")!, 0, 5);
  expect(read()).toBe(true);
  caret(el.querySelector("p")!, 3);
  expect(read()).toBe(true);
});

test("typing !!! and a space at the start of a paragraph makes a callout", async () => {
  start();
  caret(el.querySelector("p")!, 0);
  type(el, "!!! hi");
  expect(shape(ed())).toBe('callout "hi"');
  ed().undo();
  ed().undo();
  expect(shape(ed())).toBe('paragraph "!!!"');
});

// A point inside the tone button, where Chromium's and WebKit's target range ends after Shift+Down
// onto the callout's line, read as the end of the callout's text, so typing over the range deleted
// "Careful" too (hunt 3, side finding of bug D). It reads as the gap the button sits in: the start
// of the callout's own text. The callout stays around its paragraph (Julian 2026-12-23, 'Keep the callout').
const beforeCallout = (): Editor => {
  editor = createCalloutEditor({
    peer: "me",
    doc: doc(
      marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
      marker(pid("c", 0), "callout"), text(pid("c", 1), "Careful"),
      marker(pid("i", 0), "paragraph", {}, pid("c", 0)), text(pid("i", 1), "Inside"),
    ),
  }).mount(el);
  return editor;
};
const pText = (): Text => el.querySelector("p")!.firstChild as Text;
const tone = (): HTMLButtonElement => el.querySelector("aside button")!;
const inButton: [string, () => Node][] = [["the button", () => tone()], ["the button's label", () => tone().firstChild!]];
for (const [where, node] of inButton) {
  test(`typing over a range from a line's end into ${where} keeps the callout's text`, () => {
    beforeCallout();
    window.getSelection()!.setBaseAndExtent(pText(), 1, node(), 0);
    expect(ed().selectionOffsets()).toEqual({ from: 2, to: 3 });
    type(el, "X");
    expect(shape(ed())).toBe('paragraph "pXCareful"\ncallout\n  paragraph "Inside"');
  });
}
test("a caret in the tone button types at the start of the callout's text", () => {
  beforeCallout();
  window.getSelection()!.setBaseAndExtent(tone(), 0, tone(), 0);
  type(el, "X");
  expect(shape(ed())).toBe('paragraph "p"\ncallout "XCareful"\n  paragraph "Inside"');
});

// A callout stays around its paragraph when its own line goes (Julian 2026-12-23, 'Keep the
// callout'), with the tone it was drawn with; with that line empty, Backspace pulls its first
// paragraph up into it instead (Julian 2026-12-23, 'Pull the first paragraph up').
const fromPage = (html: string): Editor => {
  editor = createCalloutEditor({ peer: "me", doc: fromHtml(html, { ...kit, views: [...kit.views, callout, highlight] }) }).mount(el);
  return editor;
};
const calloutId = (): ReturnType<typeof pid> => {
  const found = project(ed().doc, undefined, { schema: ed().schema }).children.find((b) => b.kind === "block" && b.blockType === "callout");
  if (found?.kind !== "block") throw new Error("no callout");
  return found.id;
};
const introId = (): ReturnType<typeof pid> => {
  const first = project(ed().doc, undefined, { schema: ed().schema }).children[0];
  if (first?.kind !== "block") throw new Error("no first block");
  return first.id;
};
test("typing over a range into a callout's start keeps the callout, drawn with its tone, around its paragraph", () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn">Careful<p>Inside</p></aside>');
  ed().select({ anchor: { block: introId(), offset: 5 }, focus: { block: calloutId(), offset: 0 } });
  ed().type("X");
  expect([shape(ed()), el.querySelector("aside")?.getAttribute("data-tone")]).toEqual(['paragraph "IntroXCareful"\ncallout[tone=warn]\n  paragraph "Inside"', "warn"]);
});
test("Backspace on a callout's empty own line pulls its first paragraph up; the next joins it onto the line above", async () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  const out: string[] = [];
  for (let i = 0; i < 2; i++) {
    await press(el, "Backspace");
    out.push(`${shape(ed())} @${ed().selectionOffsets()?.from}`);
  }
  expect(out).toEqual(['paragraph "Intro"\ncallout[tone=warn] "Inside" @7', 'paragraph "IntroInside" @6']);
});
test("Delete at the end of the line above a callout's empty own line pulls its first paragraph up and keeps the caret", async () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: introId(), offset: 5 } });
  input(el, "deleteContentForward");
  await Promise.resolve();
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('paragraph "Intro"\ncallout[tone=warn] "Inside" @6');
});
test("Backspace at the start of a blockquote with its own text joins that text up and keeps the quote around its paragraph", async () => {
  editor = createCalloutEditor({ peer: "me", doc: doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Intro"),
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "Quote"), marker(pid("i", 0), "paragraph", {}, pid("q", 0)), text(pid("i", 1), "Inside")) }).mount(el);
  ed().select({ anchor: { block: pid("q", 0), offset: 0 } });
  await press(el, "Backspace");
  expect(shape(ed())).toBe('paragraph "IntroQuote"\nblockquote\n  paragraph "Inside"');
});
test("Backspace on a callout's empty own line, when it holds only a list, lets the callout go and the list moves out", async () => {
  fromPage('<p>Intro</p><aside class="callout"><ul><li>One</li><li>Two</li></ul></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  await press(el, "Backspace");
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('paragraph "Intro"\nlist\n  list-item "One"\n  list-item "Two" @6');
});
test("typing, Enter or a two-line paste over exactly an empty-line callout's marker keeps the callout around its paragraph", async () => {
  const out: string[] = [];
  for (const act of [() => ed().type("X"), () => press(el, "Enter"), () => firePaste(el, "Y\nZ", "")]) {
    editor?.destroy();
    fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
    ed().select({ anchor: { block: introId(), offset: 5 }, focus: { block: calloutId(), offset: 0 } });
    await act();
    out.push(shape(ed()));
  }
  expect(out).toEqual([
    'paragraph "IntroX"\ncallout[tone=warn]\n  paragraph "Inside"',
    'paragraph "Intro"\nparagraph\ncallout[tone=warn]\n  paragraph "Inside"',
    'paragraph "IntroY"\nparagraph "Z"\ncallout[tone=warn]\n  paragraph "Inside"',
  ]);
});
test("a delete no key asked about, on a callout's empty own line, does what Backspace does", async () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  input(el, "deleteContentBackward");
  await Promise.resolve();
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('paragraph "Intro"\ncallout[tone=warn] "Inside" @7');
});
test("Backspace on the empty line of a callout that is the document's first block and holds only a list lets it go, the caret in the list", async () => {
  fromPage('<aside class="callout"><ul><li>One</li></ul></aside><p>After</p>');
  const first = project(ed().doc, undefined, { schema: ed().schema }).children[0];
  if (first?.kind !== "block") throw new Error("no first block");
  ed().select({ anchor: { block: first.id, offset: 0 } });
  await press(el, "Backspace");
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('list\n  list-item "One"\nparagraph "After" @2');
});
test("a delete whose target range runs over the callout's marker is still asked at the caret, on the callout's empty own line", async () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  const e = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
  const intro = el.querySelector("p")!.firstChild!, aside = el.querySelector("aside")!;
  Object.defineProperty(e, "getTargetRanges", { value: () => [new StaticRange({ startContainer: intro, startOffset: 5, endContainer: aside, endOffset: 0 })] });
  el.dispatchEvent(e);
  await Promise.resolve();
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('paragraph "Intro"\ncallout[tone=warn] "Inside" @7');
});
// As a browser sends them: the keydown, then, unclaimed, a word or line delete, not a character
// delete, so these reach the rule only through their own key's binding.
test("Alt or Mod with Backspace on a callout's empty own line, or with Delete at the end of the line above, pulls its first paragraph up too", async () => {
  const gestures = [["Backspace", "alt", false, "deleteWordBackward"], ["Backspace", "mod", false, "deleteSoftLineBackward"], ["Backspace", "alt", true, "deleteWordBackward"], ["Backspace", "mod", true, "deleteSoftLineBackward"], ["Delete", "alt", false, "deleteWordForward"], ["Delete", "alt", true, "deleteWordForward"], ["Delete", "mod", false, "deleteSoftLineForward"], ["Delete", "mod", true, "deleteSoftLineForward"]] as const;
  const out: string[] = [];
  for (const [name, mod, shift, inputType] of gestures) {
    editor?.destroy();
    el.replaceChildren();
    fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
    ed().select({ anchor: name === "Backspace" ? { block: calloutId(), offset: 0 } : { block: introId(), offset: 5 } });
    const key = new KeyboardEvent("keydown", { key: name, altKey: mod === "alt", metaKey: mod === "mod", shiftKey: shift, cancelable: true, bubbles: true });
    el.dispatchEvent(key);
    if (!key.defaultPrevented) input(el, inputType);
    await Promise.resolve();
    out.push(`${mod}${shift ? "-shift" : ""}-${name}: ${shape(ed()).replace("\n", " | ")}`);
  }
  expect(out).toEqual(['alt-Backspace', 'mod-Backspace', 'alt-shift-Backspace', 'mod-shift-Backspace', 'alt-Delete', 'alt-shift-Delete', 'mod-Delete', 'mod-shift-Delete'].map((g) => `${g}: paragraph "Intro" | callout[tone=warn] "Inside"`));
});
test("a delete while composing, on a callout's empty own line, is left to the composition", async () => {
  fromPage('<p>Intro</p><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  const e = new InputEvent("beforeinput", { inputType: "deleteContentBackward", isComposing: true, cancelable: true, bubbles: true });
  el.dispatchEvent(e);
  await Promise.resolve();
  expect(shape(ed())).toBe('paragraph "Intro"\ncallout[tone=warn]\n  paragraph "Inside"');
});
// Backspace at the start of a callout's own text, right under a details, joins that text onto the
// details' last line, as a paragraph's does, and the callout stays around its paragraph (Julian
// 2026-12-24, 'Join it, as a paragraph does'). Chromium and WebKit aim this Backspace at the tone
// button's label, which the editor sets aside, so the key itself must do it: measured, with the
// details closed, Chromium and WebKit changed nothing, Firefox joined.
test("Backspace at the start of a callout's own text, under a details, joins it onto the details' last line, as Chromium aims it", async () => {
  fromPage('<details><summary>Why</summary><p>One</p></details><aside class="callout" data-tone="warn">Careful<p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  const key = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  el.dispatchEvent(key);
  if (!key.defaultPrevented) {
    const label = el.querySelector("aside button")!.firstChild!;
    const own = [...el.querySelector("aside")!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
    const e = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [new StaticRange({ startContainer: label, startOffset: 4, endContainer: own, endOffset: 0 })] });
    el.dispatchEvent(e);
  }
  await Promise.resolve();
  expect(`${shape(ed())} @${ed().selectionOffsets()?.from}`).toBe('details "Why"\n  paragraph "OneCareful"\ncallout[tone=warn]\n  paragraph "Inside" @8');
  // One undo gives the callout back as it was.
  ed().undo();
  expect(shape(ed())).toBe('details "Why"\n  paragraph "One"\ncallout[tone=warn] "Careful"\n  paragraph "Inside"');
});
test("Backspace on a callout's empty own line, under a details, still pulls its first paragraph up", async () => {
  fromPage('<details><summary>Why</summary><p>One</p></details><aside class="callout" data-tone="warn"><p>Inside</p></aside>');
  ed().select({ anchor: { block: calloutId(), offset: 0 } });
  await press(el, "Backspace");
  expect(shape(ed())).toBe('details "Why"\n  paragraph "One"\ncallout[tone=warn] "Inside"');
});
// A delete with no keydown (a phone keyboard's) after a details joins as the key does (Julian
// 2026-12-24, 'Bind the join to them'), whatever the browser aims it at: Chromium's target for the
// callout, from the tone label, changed nothing; one from the summary's end took the hidden body.
test("a delete with no key, after a details, joins a callout's text or a paragraph onto its last line, the body kept", async () => {
  const bare = (target: () => StaticRange): void => {
    const e = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [target()] });
    el.dispatchEvent(e);
  };
  const lastId = (): ReturnType<typeof pid> => {
    const b = project(ed().doc, undefined, { schema: ed().schema }).children.at(-1);
    if (b?.kind !== "block") throw new Error("no last block");
    return b.id;
  };
  const out: string[] = [];
  fromPage('<details><summary>Why</summary><p>One</p></details><aside class="callout" data-tone="warn">Careful<p>Inside</p></aside>');
  ed().select({ anchor: { block: lastId(), offset: 0 } });
  bare(() => new StaticRange({ startContainer: el.querySelector("aside button")!.firstChild!, startOffset: 4, endContainer: [...el.querySelector("aside")!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!, endOffset: 0 }));
  await Promise.resolve();
  out.push(shape(ed()));
  editor?.destroy();
  el.replaceChildren();
  fromPage('<details><summary>Why</summary><p>One</p></details><p>After</p>');
  ed().select({ anchor: { block: lastId(), offset: 0 } });
  bare(() => new StaticRange({ startContainer: [...el.querySelector("[data-z-details-summary]")!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!, startOffset: 3, endContainer: el.querySelector("[data-z-details] + p")!.firstChild!, endOffset: 0 }));
  await Promise.resolve();
  out.push(shape(ed()));
  expect(out).toEqual(['details "Why"\n  paragraph "OneCareful"\ncallout[tone=warn]\n  paragraph "Inside"', 'details "Why"\n  paragraph "OneAfter"']);
});
// Alt+ and Mod+Backspace just after a details join, as Backspace does (Julian 2026-12-24, 'Join, as
// Backspace does'). Measured on main: Firefox aimed Alt+Backspace at the details' last word and
// deleted it before joining; Chromium and WebKit, and every engine on Meta+Backspace, did nothing.
// Sent here as a browser sends them, with Firefox's target if the key is left unclaimed.
test("Alt+ and Mod+Backspace just after a details join a callout's text or a paragraph onto its last line, nothing deleted", async () => {
  const gestures = [["alt", false, "deleteWordBackward"], ["alt", true, "deleteWordBackward"], ["mod", false, "deleteSoftLineBackward"], ["mod", true, "deleteSoftLineBackward"]] as const;
  const out: string[] = [];
  for (const after of ['<aside class="callout" data-tone="warn">Careful<p>Inside</p></aside>', "<p>After</p>"]) {
    for (const [mod, shift, inputType] of gestures) {
      editor?.destroy();
      el.replaceChildren();
      fromPage(`<details><summary>Why</summary><p>One two</p></details>${after}`);
      const last = project(ed().doc, undefined, { schema: ed().schema }).children.at(-1);
      if (last?.kind !== "block") throw new Error("no last block");
      ed().select({ anchor: { block: last.id, offset: 0 } });
      const key = new KeyboardEvent("keydown", { key: "Backspace", altKey: mod === "alt", metaKey: mod === "mod", shiftKey: shift, cancelable: true, bubbles: true });
      el.dispatchEvent(key);
      if (!key.defaultPrevented) {
        const body = el.querySelector("[data-z-details] p")!.firstChild!;
        const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
        Object.defineProperty(e, "getTargetRanges", { value: () => [new StaticRange({ startContainer: body, startOffset: 4, endContainer: el.querySelector("aside button")?.firstChild ?? el.querySelector("[data-z-details] + p")!.firstChild!, endOffset: el.querySelector("aside") === null ? 0 : 4 })] });
        el.dispatchEvent(e);
      }
      await Promise.resolve();
      out.push(`${mod}${shift ? "-shift" : ""}: ${shape(ed()).replace(/\n/g, " | ")}`);
    }
  }
  const joined = (s: string) => ["alt", "alt-shift", "mod", "mod-shift"].map((g) => `${g}: ${s}`);
  expect(out).toEqual([...joined('details "Why" |   paragraph "One twoCareful" | callout[tone=warn] |   paragraph "Inside"'), ...joined('details "Why" |   paragraph "One twoAfter"')]);
});
// Alt+Delete at the end of a details' last line joins the line after it, as Delete does (Julian
// 2026-12-24, 'Join only, as Delete does'). Measured on main: WebKit aimed the word delete at the
// end of the next line's first word, so a callout lost its own word "Careful"; Chromium and Firefox
// only joined. Sent here as WebKit sends it if the key is left unclaimed.
test("Alt+Delete at the end of a details' last line joins a callout's text or a paragraph onto it, nothing deleted", async () => {
  const textNode = (t: string): Text => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (n.textContent === t) return n as Text;
    throw new Error(`no text node ${t}`);
  };
  const out: string[] = [];
  for (const [after, word] of [['<aside class="callout" data-tone="warn">Careful<p>Inside</p></aside>', "Careful"], ["<p>After</p>", "After"]] as const) {
    for (const shift of [false, true]) {
      editor?.destroy();
      el.replaceChildren();
      fromPage(`<details><summary>Why</summary><p>One two</p></details>${after}`);
      const body = project(ed().doc, undefined, { schema: ed().schema }).children[0];
      const line = body?.kind === "block" ? body.children[0] : undefined;
      if (line?.kind !== "block") throw new Error("no body line");
      ed().select({ anchor: { block: line.id, offset: 7 } });
      const key = new KeyboardEvent("keydown", { key: "Delete", altKey: true, shiftKey: shift, cancelable: true, bubbles: true });
      el.dispatchEvent(key);
      if (!key.defaultPrevented) {
        const e = new InputEvent("beforeinput", { inputType: "deleteWordForward", cancelable: true, bubbles: true });
        Object.defineProperty(e, "getTargetRanges", { value: () => [new StaticRange({ startContainer: textNode("One two"), startOffset: 7, endContainer: textNode(word), endOffset: word.length })] });
        el.dispatchEvent(e);
      }
      await Promise.resolve();
      out.push(`${shift ? "alt-shift" : "alt"}: ${shape(ed()).replace(/\n/g, " | ")} @${ed().selectionOffsets()?.from}`);
    }
  }
  const joined = (s: string) => ["alt", "alt-shift"].map((g) => `${g}: ${s}`);
  expect(out).toEqual([...joined('details "Why" |   paragraph "One twoCareful" | callout[tone=warn] |   paragraph "Inside" @12'), ...joined('details "Why" |   paragraph "One twoAfter" @12')]);
});

// Between two lines inside a details' body the word deletes join as Backspace and Delete do (Julian
// 2026-12-24, 'Join only, everywhere'); inside a line they are the browser's. A second details
// right after it is kept, as Delete keeps it: the details guard is asked before any join.
test("Alt+Backspace and Alt+Delete between a details' body lines join, mid-line are the browser's, and before a second details change nothing", () => {
  const bodyOf = (n: number) => {
    const d = project(ed().doc, undefined, { schema: ed().schema }).children[0];
    const b = d?.kind === "block" ? d.children[n] : undefined;
    if (b?.kind !== "block") throw new Error("no body line");
    return b.id;
  };
  const press = (key: string, mods: KeyboardEventInit) => {
    const e = new KeyboardEvent("keydown", { key, altKey: true, ...mods, cancelable: true, bubbles: true });
    el.dispatchEvent(e);
    return `${key}${mods.shiftKey === true ? "+shift" : ""} claimed=${e.defaultPrevented}`;
  };
  const out: string[] = [];
  for (const [key, at] of [["Backspace", { n: 1, offset: 0 }], ["Delete", { n: 0, offset: 7 }]] as const) {
    editor?.destroy();
    el.replaceChildren();
    fromPage("<details><summary>Why</summary><p>One two</p><p>Three</p></details>");
    ed().select({ anchor: { block: bodyOf(at.n), offset: at.offset } });
    out.push(`body ${press(key, {})}`);
  }
  editor?.destroy();
  el.replaceChildren();
  fromPage("<details><summary>Why</summary><p>One two</p></details><p>After</p>");
  ed().select({ anchor: { block: bodyOf(0), offset: 3 } });
  out.push(`mid-line ${press("Delete", {})}`);
  for (const shiftKey of [false, true]) {
    editor?.destroy();
    el.replaceChildren();
    fromPage("<details><summary>One</summary><p>Body</p></details><details><summary>Two</summary><p>More</p></details>");
    const was = shape(ed());
    ed().select({ anchor: { block: bodyOf(0), offset: 4 } });
    out.push(`second details ${press("Delete", { shiftKey })} unchanged=${shape(ed()) === was}`);
  }
  expect(out).toEqual(["body Backspace claimed=true", "body Delete claimed=true", "mid-line Delete claimed=false", "second details Delete claimed=true unchanged=true", "second details Delete+shift claimed=true unchanged=true"]);
});

// The tone button is editable chrome, not a caretless control: the editor moves a caret out of a
// view's contenteditable=false control only (Julian 2026-12-25, 'WebKit: caret out of the toggle';
// item I's 'Only skip non-editable controls'), so a caret the browser puts in its label stays.
test("a caret the browser leaves in the tone button's label is left there", () => {
  editor = createCalloutEditor({ peer: "me", doc: doc(marker(pid("a", 0), "callout"), text(pid("a", 1), "hello")) }).mount(el);
  const label = el.querySelector("aside button")!.firstChild!;
  expect(label.textContent).toBe("info");
  window.getSelection()!.collapse(label, 2);
  document.dispatchEvent(new Event("selectionchange"));
  expect([window.getSelection()!.anchorNode, window.getSelection()!.anchorOffset]).toEqual([label, 2]);
});
