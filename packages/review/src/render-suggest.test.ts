// @vitest-environment jsdom
// A proposal's paint: review's views draw a suggest-insert run as <ins class=zsuggest> and a
// suggest-delete run as <del class=zsuggest>, each carrying its thread handle (spec §5).
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, markText, textBlock, toHtml, type Doc, type Editor, type MarkDef, type Vocabulary } from "@zettel/editor";
import { doc, marker, pid, text } from "@zettel/editor/testing";
import { marks, review } from "./index.js";

const vocabulary: Vocabulary = { views: [...review.views], definitions: [...review.definitions] };
const block = pid("a", 0);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

// `words` with each [from, to, mark, handle] proposal on it.
const proposed = (words: string, ...spans: readonly (readonly [number, number, MarkDef<"string">, string])[]): Doc => {
  editor = createEditor({ ...vocabulary, doc: doc(marker(block, textBlock.name), text(pid("a", 1), words)) }).mount(el);
  editor.select({ anchor: { block, offset: 0 } });
  for (const [from, to, mark, handle] of spans) expect(editor.run((state) => markText(state, state.block(block)!, from, to, mark, handle))).toBe(true);
  return editor.doc;
};
const drawn = (d: Doc, v: Vocabulary = vocabulary): HTMLElement => {
  const out = document.createElement("div");
  out.innerHTML = toHtml(d, v);
  return out;
};

test("a suggest-insert run paints as <ins class=zsuggest>, a suggest-delete run as <del class=zsuggest> (spec §5)", () => {
  const out = drawn(proposed("the quick brown fox", [4, 9, marks["suggest-delete"], "bot.99"], [10, 15, marks["suggest-insert"], "bot.99"]));
  expect(out.querySelector("del.zsuggest")?.textContent).toBe("quick");
  expect(out.querySelector("del.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.99");
  expect(out.querySelector("ins.zsuggest")?.textContent).toBe("brown");
  expect(out.querySelector("ins.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.99");
  expect(out.querySelectorAll("del").length).toBe(1);
  expect(out.textContent).toBe("the quick brown fox");
});

test("overlapping suggestion marks retain their own handles instead of aliasing", () => {
  const out = drawn(proposed("overlap", [0, 7, marks["suggest-insert"], "bot.insert"], [0, 7, marks["suggest-delete"], "bot.delete"]));
  expect(out.querySelector("ins.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.insert");
  expect(out.querySelector("del.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.delete");
  // The <del> outside the <ins>, as core drew them before the marks left it.
  expect(out.querySelector("del.zsuggest > ins.zsuggest")?.textContent).toBe("overlap");
});

test("without review's views a proposal is drawn as plain text: core draws no review mark", () => {
  const out = drawn(proposed("the quick", [4, 9, marks["suggest-insert"], "bot.99"]), { definitions: [...review.definitions, marks["suggest-insert"]] });
  expect(out.querySelector("ins")).toBeNull();
  expect(out.textContent).toBe("the quick");
});
