// @vitest-environment jsdom
// M2.5 Task 8, the wiring half — the gestures reach a real, mounted editor. The op
// composition itself is gated model-level next door (@zettel/editor's
// input-rule-ops.test.ts); what this file answers is the surface's own questions:
// does the keystroke get intercepted, is the batch closed so the conversion is its own
// undo unit, and does a key that matches no rule get left alone for the editor to type.
import { test, expect, beforeEach, afterEach } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { attributesAt, createAllocator, doc, spliceAt, positionCount, marker, text, pid } from "@zettel/model";
import { cellKey, tableIsland } from "@zettel/island-table";
import { handleVocabularyKeydown, type InputRuleDeps } from "./input-rules-wiring.ts";
import { DOCUMENT_FEATURES, REPLY_FEATURES, type SurfaceFeatures } from "./surfaces.ts";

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

// Places a collapsed caret at a MODEL offset by walking the rendered text nodes.
const selectCaretAt = (modelOffset: number): void => {
  const blocks = Array.from(el.children);
  let seen = 0;
  for (const b of blocks) {
    seen += 1; // the block's own marker occupies one position
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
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
  throw new Error(`no DOM point for model offset ${modelOffset}`);
};

const setup = (text: string, opts: { composing?: boolean; features?: SurfaceFeatures } = {}) => {
  const alloc = createAllocator("seat", 500);
  const instance = createEditor({ agent: "seat", alloc });
  editor = instance;
  instance.mount(el);
  instance.type(text);
  const deps: InputRuleDeps = {
    editor: () => editor,
    alloc,
    composing: () => opts.composing ?? false,
    // The document surface unless a test says otherwise: these gates were written for the
    // full vocabulary and must keep testing it.
    features: opts.features ?? DOCUMENT_FEATURES,
  };
  return { deps, editor: instance };
};

test("typing the space of '- ' converts the block and swallows the keystroke", () => {
  const { deps } = setup("-");
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
  expect(el.querySelector("ul > li")).not.toBeNull();
  expect(el.textContent).toBe(""); // the dash was consumed, nothing else typed
});

test("a structural trigger inside an existing list item is left as literal input", () => {
  const { deps } = setup("-");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  editor!.type("-");
  const beforeRefusal = editor!.doc;
  const e = key(" ");

  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
  expect(editor!.doc).toBe(beforeRefusal);
  expect(el.querySelectorAll("ul")).toHaveLength(1);
  expect(el.querySelectorAll("li")).toHaveLength(1);

  editor!.type(" ");
  expect(el.textContent).toBe("- ");
});

test("a list conversion inside a blockquote stays nested at the mounted seam", () => {
  const { deps } = setup("");
  const quoteId = pid("source", 0);
  const paragraphId = pid("source", 1);
  editor!.setDoc(doc(
    marker(quoteId, "blockquote"),
    marker(paragraphId, "paragraph", {}, quoteId),
    text(pid("source", 2), "-"),
  ));
  const trigger = el.querySelector("blockquote p")!.firstChild as Text;
  const range = document.createRange();
  range.setStart(trigger, 1);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);

  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("blockquote > ul > li")).not.toBeNull();
  expect(Array.from(el.children).filter((child) => child.tagName === "UL")).toHaveLength(0);
});

test("'1. ' converts to an ordered list", () => {
  const { deps } = setup("1.");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("ol > li")).not.toBeNull();
  expect(el.querySelector("ul")).toBeNull();
});

test("'2. ' preserves the typed start on the ordered-list record and its mounted DOM", () => {
  const { deps } = setup("2.");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);

  const list = el.querySelector<HTMLOListElement>("ol");
  expect(list).not.toBeNull();
  expect(list!.start).toBe(2);
  expect(list!.getAttribute("start")).toBe("2");
  expect(attributesAt(editor!.doc, 0)["start"]).toBe(2);

  editor!.undo();
  expect(el.querySelector("ol")).toBeNull();
  expect(el.textContent).toBe("2.");
});

test("'[ ] ' converts to an unchecked task list item", () => {
  const { deps } = setup("[ ]");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  const box = el.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]');
  expect(box).not.toBeNull();
  expect(box!.checked).toBe(false);
  expect(el.querySelector("ul > li")).not.toBeNull();
  expect(el.textContent).toBe("");
});

test("'[x] ' at the start of a bullet item converts it to a checked task item", () => {
  const { deps } = setup("-");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  editor!.type("[x]");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  const box = el.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]');
  expect(box).not.toBeNull();
  expect(box!.checked).toBe(true);
  expect(el.textContent).toBe("");
});

test("'> ' converts to a blockquote", () => {
  const { deps } = setup(">");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("blockquote")).not.toBeNull();
});

test("'# ', '## ', and '### ' convert to h1, h2, and h3", () => {
  const h1 = setup("#");
  expect(handleVocabularyKeydown(key(" "), h1.deps)).toBe(true);
  expect(el.querySelector("h1")).not.toBeNull();
  expect(el.querySelector("p")).toBeNull();

  h1.editor.destroy();
  editor = undefined;
  el.innerHTML = "";

  const h2 = setup("##");
  expect(handleVocabularyKeydown(key(" "), h2.deps)).toBe(true);
  expect(el.querySelector("h2")).not.toBeNull();

  h2.editor.destroy();
  editor = undefined;
  el.innerHTML = "";

  const h3 = setup("###");
  expect(handleVocabularyKeydown(key(" "), h3.deps)).toBe(true);
  expect(el.querySelector("h3")).not.toBeNull();
});

test("markdown block rules resolve and dispatch inside a table cell", () => {
  const { deps } = setup("");
  const island = pid("table", 0);
  const row = pid("row", 0);
  const column = pid("column", 0);
  const cell = doc(marker(pid("cell", 0), "paragraph"), text(pid("cell", 1), "#"));
  editor!.setDoc(doc(
    marker(pid("outer", 0), "paragraph"),
    tableIsland(island, [row], [column], { [cellKey(row, column)]: cell }),
  ));
  const cellParagraph = el.querySelector<HTMLTableCellElement>("td[data-z-slot]")!.querySelector("p")!;
  const trigger = cellParagraph.firstChild as Text;
  const range = document.createRange();
  range.setStart(trigger, 1);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);

  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("td[data-z-slot] h1")?.textContent).toBe("");
  expect(el.querySelector("table")?.closest("p")).not.toBeNull();
  expect(editor!.selectionOffsets()).toBeNull();
  expect(editor!.activeSelection()?.path).toEqual([{ islandId: island, slotId: cellKey(row, column) }]);
});

test("a space after a backtick-delimited span converts it to inline code and leaves a plain exit space", () => {
  const { deps } = setup("`console.log('')`");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  const code = el.querySelector("code");
  expect(code).not.toBeNull();
  expect(code!.textContent).toBe("console.log('')");
  expect(el.textContent).toBe("console.log('') ");
  const sel = editor!.selectionOffsets()!;
  expect(sel.from).toBe(sel.to);
  expect(attributesAt(editor!.doc, sel.from - 1)["code"]).toBeUndefined();
});

test("a fence converts on Enter and renders as <pre>", () => {
  const { deps } = setup("```ts");
  expect(handleVocabularyKeydown(key("Enter"), deps)).toBe(true);
  expect(el.querySelector("pre")).not.toBeNull();
});

test("a fence converts on Space and renders as <pre>", () => {
  const { deps } = setup("```");
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(true);
  expect(el.querySelector("pre")).not.toBeNull();
});

// Task 3 review, Important 1: the OTHER call site fed by `blockSpanAt` -- the `blockType`
// argument to `matchInputRule` -- has its own reason to read the EFFECTIVE type, and it
// is more dangerous than the checklist regression this task's other test guards.
// `matchInputRule` (input-rules.ts:54) refuses EVERY markdown trigger when `blockType ===
// "code"` -- that one line is what stops "- " from mangling a fence's contents. A fence is
// made by `turnInto(doc, markerId, "code", ...)`, a MARK op that never touches the
// marker's own structural type, so if this call site ever read `structuralType` instead of
// `effectiveType` the guard would silently stop applying: every fence in the document would
// look like a plain paragraph to `matchInputRule`, and typing "- ", "# ", "> " or "1. "
// inside one would rewrite the author's code. `input-rules.test.ts` only tests the guard
// itself (passes the literal string "code"); `input-rule-ops.test.ts`'s `Reading`-level
// tests only exercise `packages/editor/src/input-rule-ops.ts`, never this file's own
// `span.effectiveType` read at `input-rules-wiring.ts:56`. This is the only test in either
// file that converts a block to a fence AND THEN fires a trigger inside it.
test("inside a fenced code block, a markdown trigger does not fire -- the fence guard depends on the wiring reading the EFFECTIVE type", () => {
  const { deps } = setup("```");
  expect(handleVocabularyKeydown(key("Enter"), deps)).toBe(true); // "```" + Enter -> a fence
  expect(el.querySelector("pre")).not.toBeNull();
  editor!.type("-"); // a literal dash, typed inside the now-empty fence
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(false); // no rule fires inside code
  expect(e.defaultPrevented).toBe(false); // the space is left for the document to type
  expect(el.querySelector("ul")).toBeNull(); // never becomes a list
  expect(el.querySelector("pre")).not.toBeNull(); // the fence itself is untouched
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
    features: DOCUMENT_FEATURES,
  };
  expect(handleVocabularyKeydown(key(" "), deps)).toBe(false);
});

// --- where the caret lands (reported from a real browser run, 2026-08-01) ---
//
// EVERY fixture here has a SECOND block after the converted one, and that is the whole
// point. With a single-block doc these all pass against the broken code: `dispatch`
// clamps an out-of-range caret to the document's live end, and in a one-block document
// the live end IS the right answer. A real record always has more document after the
// paragraph you are converting, and then the stale offset is merely "still valid" and
// points into the NEXT block.

// A converted block followed by a sibling — the shape every real document has.
const setup2 = (trigger: string) => {
  const alloc = createAllocator("seat", 500);
  editor = createEditor({ agent: "seat", alloc });
  editor.mount(el);
  editor.type(trigger);
  // A second block after it, then put the caret back at the end of the trigger.
  const deps: InputRuleDeps = {
    editor: () => editor, alloc, composing: () => false, features: DOCUMENT_FEATURES,
  };
  return { deps, alloc };
};

test("after a '> ' conversion the caret sits at the blockquote's content start, not in the next block", () => {
  const { deps } = setup2(">");
  // Append a following block by dispatching one directly, then re-place the caret.
  const d = editor!.doc;
  editor!.dispatch(spliceAt(d, positionCount(d), 0, [marker(pid("seat", 9000), "paragraph"), text(pid("seat", 9001), "next")]));
  selectCaretAt(2); // right after the ">" in the first block
  handleVocabularyKeydown(key(" "), deps);
  const sel = editor!.selectionOffsets()!;
  expect(sel.from).toBe(sel.to);
  expect(sel.from).toBe(1); // the blockquote's content start
  expect(el.querySelector("blockquote")!.textContent).toBe("");
});

test("after a fence conversion the caret sits inside the fence, not `consume` positions past it", () => {
  const { deps } = setup2("```ts");
  const d = editor!.doc;
  editor!.dispatch(spliceAt(d, positionCount(d), 0, [marker(pid("seat", 9000), "paragraph"), text(pid("seat", 9001), "next")]));
  selectCaretAt(6); // right after "```ts"
  handleVocabularyKeydown(key("Enter"), deps);
  const sel = editor!.selectionOffsets()!;
  expect(sel.from).toBe(1); // inside the empty fence
});

test("after a '- ' conversion the caret sits at the item's content start", () => {
  const { deps } = setup2("-");
  const d = editor!.doc;
  editor!.dispatch(spliceAt(d, positionCount(d), 0, [marker(pid("seat", 9000), "paragraph"), text(pid("seat", 9001), "next")]));
  selectCaretAt(2);
  handleVocabularyKeydown(key(" "), deps);
  const sel = editor!.selectionOffsets()!;
  expect(sel.from).toBe(2); // [0]=list marker, [1]=item marker, content at 2
});

// ---- the surface's vocabulary gates the rules ---------------------------------------------
//
// A rule the surface does not have must be DECLINED -- returned false, with preventDefault
// NOT called -- so the characters the author typed survive as ordinary text. Swallowing "- "
// and giving nothing back in exchange is the one outcome worse than not converting.

test("a block rule the surface lacks is declined, and the keystroke is left alone", () => {
  const noBlocks: SurfaceFeatures = { ...REPLY_FEATURES, blocks: new Set() };
  const { deps } = setup("-", { features: noBlocks });
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented, "a declined rule must not swallow the character").toBe(false);
  expect(el.querySelector("ul")).toBeNull();
  expect(el.textContent).toBe("-"); // the dash is still there for the browser to keep typing after
});

test("a heading rule is declined on the reply surface", () => {
  const { deps } = setup("##", { features: REPLY_FEATURES });
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
  expect(el.querySelector("h2")).toBeNull();
  expect(el.textContent).toBe("##");
});

// OPENED 2026-08-07: the reply surface now carries the record's block vocabulary
// (surfaces.ts's REPLY_FEATURES, re-derived from `ReplyBlockKind`), so a bullet converts here
// exactly as it does on the document surface below -- the gap this test used to guard
// (0b3d770, "it gains the gestures, and the record cannot hold the result") is closed on the
// record side (buildReplyRich takes `InlinePara.kind`), so the surface no longer has to
// pretend it cannot.
test("the reply surface converts a bullet, same as the document surface", () => {
  const { deps } = setup("-", { features: REPLY_FEATURES });
  const e = key(" ");
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
  expect(el.querySelector("ul > li")).not.toBeNull();
  expect(el.textContent).toBe(""); // the dash was consumed, nothing else typed
});

// Inline marks ARE representable in a reply, so Cmd/Ctrl+E must still work there -- the cut is
// to BLOCKS, not to formatting.
test("the reply surface still applies inline code", () => {
  const { deps } = setup("x", { features: REPLY_FEATURES });
  const e = key("e", { metaKey: true });
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
});

test("Cmd/Ctrl+E is declined when the surface has no code mark", () => {
  const noCode: SurfaceFeatures = { ...REPLY_FEATURES, marks: new Set(["bold", "italic", "link"]) };
  const { deps } = setup("x", { features: noCode });
  const e = key("e", { metaKey: true });
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
});

test("Cmd/Ctrl+E still applies inline code where the surface has the mark", () => {
  const { deps } = setup("x", { features: REPLY_FEATURES });
  const e = key("e", { metaKey: true });
  expect(handleVocabularyKeydown(e, deps)).toBe(true);
  expect(e.defaultPrevented).toBe(true);
});

test("a code fence is declined when the surface has no code block", () => {
  const noFence: SurfaceFeatures = {
    ...DOCUMENT_FEATURES,
    blocks: new Set([...DOCUMENT_FEATURES.blocks].filter((b) => b !== "code-block")),
  };
  const { deps } = setup("```", { features: noFence });
  const e = key("Enter");
  expect(handleVocabularyKeydown(e, deps)).toBe(false);
  expect(e.defaultPrevented).toBe(false);
});
