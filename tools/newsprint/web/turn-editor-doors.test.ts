// @vitest-environment jsdom
// tools/newsprint/web/turn-editor-doors.test.ts
//
// THE OTHER REPLY SURFACE. `composer-doors.test.ts` proves the composer shuts its two doors;
// this file proves the in-turn editor shuts the same two.
//
// It exists because the first cut of this task gated the surface that could not yet open the
// door and left open the one that could. The composer's guard is INERT until Task 10 grants it
// a block vocabulary -- an author cannot type a list there today. The in-turn editor's is not:
// it seeds from an EXISTING reply's markdown, so a `- one\n- two` reply arrives already a real
// list, Tab already nests it, and `writer.editReplyBlocks` already refuses the result with
// "replies take flat lists today". That is this slice's stated defect, live, on the surface
// nobody had checked.
//
// The lesson is in the shape of the fix rather than in this file: both reply surfaces are now
// born through `createReplyEditor` (reply-editor.ts), so a FOURTH one cannot be written without
// its capabilities. These tests are the receipt, not the mechanism.
import { beforeEach, expect, test } from "vitest";
import { mountTurnEditor } from "./turn-editor.ts";
import { resetSurfaceRegistry, surfaceAt } from "./surfaces.ts";
import { project } from "@zettel/projection";
import type { Doc } from "@zettel/model";
import type { ReplyBlock, ReplyInputBlock } from "@zettel/marginalia";

beforeEach(() => { resetSurfaceRegistry(); document.body.replaceChildren(); });

const forestShape = (d: Doc): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

const LIST: ReplyBlock[] = [
  { text: "one", marks: [], kind: "list-item" },
  { text: "two", marks: [], kind: "list-item" },
];
const QUOTE: ReplyBlock[] = [{ text: "quoted", marks: [], kind: "blockquote" }];

const openEdit = (blocks: readonly ReplyBlock[]) => {
  const host = document.createElement("div");
  document.body.append(host);
  const saved: { handle: string; blocks: readonly ReplyInputBlock[] }[] = [];
  const te = mountTurnEditor({
    host,
    handle: "412.anVsaWFu",
    blocks,
    onSave: (handle, next) => { saved.push({ handle, blocks: next }); },
    onCancel: () => {},
  });
  return { host, te, saved, editor: surfaceAt(host)!.editor()! };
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

const fireEnter = (host: HTMLElement): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};

// The block a split creates is EMPTY, and an empty block is invisible in `forestShape` -- so
// every split test here types into it.
const fireInsertText = (host: HTMLElement, data: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

const firePaste = (host: HTMLElement, clipboard: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => (type === "text/plain" ? clipboard : "") },
  });
  host.dispatchEvent(event);
};

// ---------------------------------------------------------------- door 1: Tab / Shift+Tab

test("Tab while editing a list reply does not nest it -- the refusal must not fire on what the surface built", () => {
  const { host, te, editor } = openEdit(LIST);
  expect(forestShape(editor.doc), "fixture: the reply arrives as a real flat list").toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"',
  );

  const items = host.querySelectorAll("li");
  expect(items).toHaveLength(2);
  caretIn(items[1]!, 1);
  const e = pressTab(host);

  expect(forestShape(editor.doc)).toBe('root\n  list\n    list-item "one"\n    list-item "two"');
  expect(te.blocks().map((block) => block.kind)).toEqual(["list-item", "list-item"]);
  expect(e.defaultPrevented, "a declined Tab is not swallowed").toBe(false);
  te.destroy();
});

test("Shift+Tab while editing a list reply is declined with it", () => {
  const { host, te, editor } = openEdit(LIST);
  const before = forestShape(editor.doc);
  const items = host.querySelectorAll("li");
  caretIn(items[1]!, 1);
  const e = pressTab(host, true);

  expect(forestShape(editor.doc)).toBe(before);
  expect(te.blocks().map((block) => block.kind)).toEqual(["list-item", "list-item"]);
  expect(e.defaultPrevented).toBe(false);
  te.destroy();
});

// ---------------------------------------------------------------- door 2: paste context

test("pasting into a blockquote reply does not parent the pasted lines to it", () => {
  const { host, te, editor } = openEdit(QUOTE);
  const quote = host.querySelector("blockquote")!;
  caretIn(quote, "quoted".length);

  firePaste(host, "\none\ntwo");

  // Every block top level. The un-gated behaviour is `blockquote > paragraph, paragraph` --
  // and that shape does not merely refuse on the way out, it LOSES the text: `fromDoc` renders
  // it as an empty "> " followed by two loose paragraphs (see the task report's §5).
  expect(forestShape(editor.doc)).toBe(
    'root\n  blockquote "quoted"\n  paragraph "one"\n  paragraph "two"',
  );
  expect(host.querySelectorAll("blockquote > p")).toHaveLength(0);
  expect(te.blocks()).toEqual([
    { text: "quoted", spans: [], kind: "blockquote" },
    { text: "one", spans: [], kind: "paragraph" },
    { text: "two", spans: [], kind: "paragraph" },
  ]);
  te.destroy();
});

// ---------------------------------------------------------------- door 3: Enter's quote fold

test("Enter in a blockquote reply does not normalize it into a container of paragraphs", () => {
  const { host, te, editor } = openEdit(QUOTE);
  const quote = host.querySelector("blockquote")!;
  caretIn(quote, "quoted".length);

  fireEnter(host);
  fireInsertText(host, "more");

  expect(forestShape(editor.doc)).toBe('root\n  blockquote "quoted"\n  paragraph "more"');
  expect(host.querySelectorAll("blockquote > p")).toHaveLength(0);
  expect(te.blocks()).toEqual([
    { text: "quoted", spans: [], kind: "blockquote" },
    { text: "more", spans: [], kind: "paragraph" },
  ]);
  te.destroy();
});

test("but Enter still continues a FLAT list reply -- the split fold is gated in part", () => {
  const { host, te, editor } = openEdit(LIST);
  caretIn(host.querySelectorAll("li")[1]!, "two".length);

  fireEnter(host);
  fireInsertText(host, "three");

  expect(forestShape(editor.doc)).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n    list-item "three"',
  );
  expect(te.blocks().map((block) => [block.kind, block.text])).toEqual([
    ["list-item", "one"], ["list-item", "two"], ["list-item", "three"],
  ]);
  te.destroy();
});
