// @vitest-environment jsdom
// Review's mention: an inline object naming a seat, drawn as a chip. Core's handling of inline
// objects is in packages/view-dom/src/inline-object-views.test.ts.
import { afterEach, expect, test } from "vitest";
import { createEditor, fromHtml, schemaOf, toHtml, type Doc, type Editor, type Vocabulary } from "@zettel/editor";
import { doc, inlineObject, marker, outline, pid, text } from "@zettel/editor/testing";
import { kit } from "@zettel/kit";
import { review } from "./index.js";

const vocabulary: Vocabulary = { ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions] };
const withMention = (seat: unknown): Doc =>
  doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hi "), inlineObject(pid("m", 10), "mention", { seat }));

let editor: Editor | undefined;
let el: HTMLElement | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; el?.remove(); });

test("mention is an inline object with a seat, declared by review's views and not by the kit's", () => {
  expect(schemaOf(vocabulary).data.inlineObjects["mention"]).toEqual({ props: { seat: "string" } });
  expect(Object.keys(schemaOf(kit).data.inlineObjects)).toEqual([]);
});

// PINNED, not round-tripping: the mention view reads nothing back from HTML (it has no
// `fromHtml`), so its chip pastes as its text.
test("a mention is drawn as its chip, and reads back from HTML as the chip's text", () => {
  const html = toHtml(withMention("ann"), vocabulary);
  expect(html).toBe('<p>hi <span class="mention" data-seat="ann" title="ann">@ann</span></p>');
  editor = createEditor({ ...vocabulary, doc: fromHtml(html, vocabulary) });
  expect(outline(editor)).toBe('paragraph "hi @ann"');
});

// A MENTION CHIP PRINTS THE WHOLE PEER NAME. It used to print the first segment only, so
// `cc/perf` painted as `@cc` -- which read as the name being stripped although the object held
// the full name all along. The title and data-seat stay.
test("a mention chip paints the full seat, with the seat in title and data-seat", () => {
  const out = document.createElement("div");
  out.innerHTML = toHtml(withMention("cc/perf"), vocabulary);
  const chip = out.querySelector<HTMLElement>(".mention")!;
  expect(chip.textContent).toBe("@cc/perf");
  expect(chip.title).toBe("cc/perf");
  expect(chip.dataset["seat"]).toBe("cc/perf");
});

test("the mention view draws the placeholder for a seat that is not a string", () => {
  el = document.body.appendChild(document.createElement("div"));
  editor = createEditor({ ...vocabulary, doc: withMention(7) }).mount(el);
  expect(el.querySelector(".mention")).toBeNull();
  expect(el.querySelector("p")!.textContent).toBe("hi ￼");
});
