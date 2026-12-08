// @vitest-environment jsdom
// The README's line, run: the kit with review's marks listed beside it draws a proposal.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, markText, type Editor } from "@zettel/editor";
import { doc, marker, pid, text } from "@zettel/editor/testing";
import { kit } from "@zettel/kit";
import { marks, review } from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

test("createEditor({ ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions] }) draws a proposal", () => {
  const block = pid("a", 0);
  editor = createEditor({ ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions], doc: doc(marker(block, "paragraph"), text(pid("a", 1), "the quick")) }).mount(el);
  editor.select({ anchor: { block, offset: 0 } });
  expect(editor.run((state) => markText(state, state.block(block)!, 4, 9, marks["suggest-insert"], "bot.1"))).toBe(true);
  expect(el.querySelector("ins.zsuggest")?.outerHTML).toBe('<ins class="zsuggest" data-z-suggestion="bot.1">quick</ins>');
  expect(editor.schema.mark("in-reply-to")?.expands).toBe(false);
});
