// @vitest-environment jsdom
// A pending proposal's words are not the document (spec §4): with review's Markdown writer the kit's
// export leaves out the text a suggest-insert marks, and says so; a suggest-delete's text stays.
import { afterEach, expect, test } from "vitest";
import { createEditor, markText, textBlock, type Editor, type Skip } from "@zettel/editor";
import { doc, marker, pid, text } from "@zettel/editor/testing";
import { kit, toMarkdown } from "@zettel/kit";
import { marks, review } from "./index.js";

const block = pid("a", 0);
let editor: Editor | undefined;
let el: HTMLElement | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; el?.remove(); });

const proposed = (): Editor => {
  el = document.body.appendChild(document.createElement("div"));
  editor = createEditor({ ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions], doc: doc(marker(block, textBlock.name), text(pid("a", 1), "the quick slow brown fox")) }).mount(el);
  editor.select({ anchor: { block, offset: 0 } });
  expect(editor.run((state) => markText(state, state.block(block)!, 4, 9, marks["suggest-delete"], "bot.99"))).toBe(true);
  expect(editor.run((state) => markText(state, state.block(block)!, 10, 15, marks["suggest-insert"], "bot.99"))).toBe(true);
  return editor;
};

test("with review's writer, the text a suggest-insert marks is left out and reported; a suggest-delete's stays", () => {
  const e = proposed();
  const skips: Skip[] = [];
  const md = toMarkdown(e.doc, { schema: e.schema, writers: [...review.markdown], onSkip: (s) => skips.push(s) });
  expect(md).toBe("the quick brown fox\n");
  expect(skips).toContainEqual({ code: "no-markdown-spelling", detail: "text marked 'suggest-insert', which its writer drops" });
  expect(skips).toContainEqual({ code: "no-markdown-spelling", detail: "mark 'suggest-delete'" });
});

test("without review's writer the kit writes the proposal's text", () => {
  const e = proposed();
  expect(toMarkdown(e.doc, { schema: e.schema })).toBe("the quick slow brown fox\n");
});
