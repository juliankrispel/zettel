// @vitest-environment jsdom
// What the kit's keys do in a block the host declares, which the kit's keys do not name: the
// README's callout, which holds paragraphs and lists, and a block that holds no blocks.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineBlock, project, type Editor } from "@zettel/editor";
import { doc, marker, outline, pid, press, text } from "@zettel/editor/testing";
import { blocks, kit } from "./index.js";

const callout = defineBlock("callout", { contains: [blocks.paragraph.name, blocks.list.name, blocks["ordered-list"].name] });
const note = defineBlock("note");

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

// A paragraph "Intro", then a `type` block "Careful now", with the caret at `offset` in the latter.
const start = (type: string, offset: number): Editor => {
  editor = createEditor({ ...kit, definitions: [callout, note], doc: doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Intro"), marker(pid("c", 0), type), text(pid("c", 1), "Careful now")) }).mount(el);
  const b = project(editor.doc, undefined, { schema: editor.schema }).children[1];
  if (b?.kind !== "block") throw new Error("no second block");
  editor.select({ anchor: { block: b.id, offset } });
  return editor;
};

test("Enter at the end of a block that holds paragraphs puts an empty paragraph inside it", async () => {
  const e = start("callout", "Careful now".length);
  await press(el, "Enter");
  expect(outline(e)).toBe('paragraph "Intro"\ncallout "Careful now"\n  paragraph');
});

test("Enter in the middle of a block that holds paragraphs moves the rest into a paragraph inside it", async () => {
  const e = start("callout", "Careful".length);
  await press(el, "Enter");
  expect(outline(e)).toBe('paragraph "Intro"\ncallout "Careful"\n  paragraph " now"');
});

test("Enter at the end of a block that holds no blocks puts an empty paragraph after it", async () => {
  const e = start("note", "Careful now".length);
  await press(el, "Enter");
  expect(outline(e)).toBe('paragraph "Intro"\nnote "Careful now"\nparagraph');
});

test("Enter in the middle of a block that holds no blocks moves the rest into a paragraph after it", async () => {
  const e = start("note", "Careful".length);
  await press(el, "Enter");
  expect(outline(e)).toBe('paragraph "Intro"\nnote "Careful"\nparagraph " now"');
});

test("Backspace at the start of a host's block joins its text onto the block before", async () => {
  for (const type of ["callout", "note"]) {
    const e = start(type, 0);
    await press(el, "Backspace");
    expect(outline(e)).toBe('paragraph "IntroCareful now"');
    e.destroy();
  }
});
