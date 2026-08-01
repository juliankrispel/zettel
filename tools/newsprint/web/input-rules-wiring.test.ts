// @vitest-environment jsdom
// M2.5 Task 8, the wiring half — the gestures reach a real, mounted editor. The op
// composition itself is gated model-level next door (@zettel/editor's
// input-rule-ops.test.ts); what this file answers is the surface's own questions:
// does the keystroke get intercepted, is the batch closed so the conversion is its own
// undo unit, and does a key that matches no rule get left alone for the editor to type.
import { test, expect, beforeEach, afterEach } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { createAllocator } from "@zettel/model";
import { handleVocabularyKeydown, type InputRuleDeps } from "./input-rules-wiring.ts";

let el: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

// A KeyboardEvent-shaped stand-in carrying only the fields the handler reads, plus a
// preventDefault we can observe. A real KeyboardEvent works too, but this makes the
// "was it intercepted?" assertion direct rather than inferred.
const key = (k: string, mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) => {
  let prevented = false;
  return {
    key: k,
    metaKey: mods.metaKey ?? false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    preventDefault: () => { prevented = true; },
    get defaultPrevented() { return prevented; },
  } as unknown as KeyboardEvent & { defaultPrevented: boolean };
};

const setup = (text: string, opts: { composing?: boolean } = {}) => {
  const alloc = createAllocator("seat", 500);
  editor = createEditor({ agent: "seat", alloc });
  editor.mount(el);
  editor.type(text);
  const deps: InputRuleDeps = {
    editor: () => editor,
    alloc,
    composing: () => opts.composing ?? false,
  };
  return { deps };
};

test("typing the space of '- ' converts the block and swallows the keystroke", () => {
  const { deps } = setup("-");
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
  expect(el.querySelector("ul > li")).not.toBeNull();
  expect(el.textContent).toBe(""); // the dash was consumed, nothing else typed
});

test("'1. ' converts to an ordered list", () => {
  const { deps } = setup("1.");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("ol > li")).not.toBeNull();
  expect(el.querySelector("ul")).toBeNull();
});

test("'> ' converts to a blockquote", () => {
  const { deps } = setup(">");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("blockquote")).not.toBeNull();
});

test("a fence converts on Enter and renders as <pre>", () => {
  const { deps } = setup("```ts");
  expect(handleVocabularyKeydown(key("Enter"), deps)).toBe(true);
  expect(el.querySelector("pre")).not.toBeNull();
});

test("ONE undo gives back the literal trigger text, not an empty paragraph", () => {
  // The undo unit comes from `dispatch` committing the whole conversion as ONE
  // compound transaction (ADR 017). The failure this guards is a conversion split
  // across several commits, where the author's first Cmd+Z would leave them in a
  // half-converted block instead of back at the text they typed.
  const { deps } = setup("-");
  handleVocabularyKeydown(key(" "), deps);
  expect(el.querySelector("ul")).not.toBeNull();
  editor!.undo();
  expect(el.querySelector("ul")).toBeNull();
  expect(el.textContent).toBe("-");
});

test("a space that matches no rule is LEFT ALONE for the editor to type", () => {
  const { deps } = setup("hello");
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false); // the space must still reach the document
});

test("no rule fires while an IME composition is in flight", () => {
  const { deps } = setup("-", { composing: true });
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
  expect(el.querySelector("ul")).toBeNull();
});

test("Cmd+E toggles the inline code mark over a selection", () => {
  const { deps } = setup("hello");
  editor!.selectAll();
  const e = key("e", { metaKey: true });
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
  expect(el.querySelector("code")).not.toBeNull();
  expect(el.querySelector("code")!.textContent).toBe("hello");
});

test("Ctrl+E works too, and Cmd+Alt+E is left for something else", () => {
  const { deps } = setup("hello");
  editor!.selectAll();
  expect(handleVocabularyKeydown(key("E", { ctrlKey: true }), deps)).toBe(true);
  expect(el.querySelector("code")).not.toBeNull();

  const alt = key("e", { metaKey: true, altKey: true });
  expect(handleVocabularyKeydown(alt, deps)).toBe(false);
  expect(alt.defaultPrevented).toBe(false);
});

test("a bare 'e' is typing, not a command", () => {
  const { deps } = setup("hello");
  const e = key("e");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
});

test("the handler is inert before the editor exists — boot order cannot crash it", () => {
  const deps: InputRuleDeps = {
    editor: () => undefined,
    alloc: createAllocator("seat", 500),
    composing: () => false,
  };
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(false);
});
