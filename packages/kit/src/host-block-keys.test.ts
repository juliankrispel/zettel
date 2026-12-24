// @vitest-environment jsdom
// What the kit's keys do in a block the host declares, which the kit's keys do not name: the
// README's callout, which holds paragraphs and lists, and a block that holds no blocks.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createEditor, defineBlock, project, view, type Editor } from "@zettel/editor";
import { doc, marker, outline, pid, press, text } from "@zettel/editor/testing";
import { setIslandAttr } from "@zettel/model";
import { blocks, kit } from "./index.js";

const callout = defineBlock("callout", { contains: [blocks.paragraph.name, blocks.list.name, blocks["ordered-list"].name], stays: true });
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

// A callout that holds a paragraph stays around it when its own line joins the block before, by
// Backspace or by typing over a range that ends at its start (hunt 3; Julian 2026-12-23, 'Keep the
// callout'). Both removed the callout and left its paragraph loose at the top level.
test("a callout's own line joins the block before, and the callout stays around its paragraph", async () => {
  const out: string[] = [];
  for (const how of ["Backspace", "range"] as const) {
    editor = createEditor({ ...kit, definitions: [callout, note], doc: doc(
      marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Intro"),
      marker(pid("c", 0), "callout"), text(pid("c", 1), "Careful"),
      marker(pid("i", 0), "paragraph", {}, pid("c", 0)), text(pid("i", 1), "Inside"),
    ) }).mount(el);
    if (how === "Backspace") {
      editor.select({ anchor: { block: pid("c", 0), offset: 0 } });
      await press(el, "Backspace");
    } else {
      editor.select({ anchor: { block: pid("p", 0), offset: 5 }, focus: { block: pid("c", 0), offset: 0 } });
      editor.type("X");
    }
    out.push(outline(editor));
    editor.destroy();
    editor = undefined;
  }
  expect(out).toEqual(['paragraph "IntroCareful"\ncallout\n  paragraph "Inside"', 'paragraph "IntroXCareful"\ncallout\n  paragraph "Inside"']);
});

// What the block made again copies and where it goes, how far the rule reaches, and that one undo
// gives the block back.
test("a block made again around what it holds keeps its type, attributes and parent; lists let go; one undo restores it", async () => {
  const toned = defineBlock("callout", { attrs: { tone: "string" }, contains: [blocks.paragraph.name, blocks.list.name], stays: true });
  const P = pid("p", 0), C = pid("c", 0);
  const mount = (...runs: Parameters<typeof doc>): Editor => {
    editor?.destroy();
    el.replaceChildren();
    editor = createEditor({ ...kit, definitions: [toned], doc: doc(...runs) }).mount(el);
    return editor;
  };
  const intro = [marker(P, "paragraph"), text(pid("p", 1), "Intro")] as const;
  const over = (e: Editor, focus: { block: ReturnType<typeof pid>; offset: number }): string => {
    e.select({ anchor: { block: P, offset: 5 }, focus });
    e.type("X");
    return outline(e);
  };
  const out: Record<string, string> = {};
  // Its attribute, two paragraphs, and a range that ends inside its text.
  let e = mount(...intro, marker(C, "callout"), text(pid("c", 1), "Careful"),
    marker(pid("i", 0), "paragraph", {}, C), text(pid("i", 1), "One"), marker(pid("j", 0), "paragraph", {}, C), text(pid("j", 1), "Two"));
  e.dispatch(setIslandAttr(C, "tone", "warn", pid("t", 0)));
  out.attrs = over(e, { block: C, offset: 4 });
  // A details inside a details is made again inside it.
  const Q = pid("q", 0);
  e = mount(...intro, marker(Q, "details"), text(pid("q", 1), "Quote"),
    marker(C, "details", {}, Q), text(pid("c", 1), "Careful"), marker(pid("i", 0), "paragraph", {}, C), text(pid("i", 1), "Inside"));
  e.select({ anchor: { block: Q, offset: 5 }, focus: { block: C, offset: 0 } });
  e.type("X");
  out.nested = outline(e);
  // A range over both markers: the outer details holds only the inner one, made again, so it is too.
  e = mount(...intro, marker(Q, "details"), text(pid("q", 1), "Quote"),
    marker(C, "details", {}, Q), text(pid("c", 1), "Careful"), marker(pid("i", 0), "paragraph", {}, C), text(pid("i", 1), "Inside"));
  out.both = over(e, { block: C, offset: 0 });
  // A details with a body.
  const D = pid("d", 0);
  e = mount(...intro, marker(D, "details"), text(pid("d", 1), "Why"), marker(pid("h", 0), "paragraph", {}, D), text(pid("h", 1), "Hidden"));
  out.details = over(e, { block: D, offset: 0 });
  // A list item with a sub-list: the lists let it go, as before.
  const L = pid("l", 0), I = pid("li", 0), S = pid("s", 0);
  e = mount(...intro, marker(L, "list"), marker(I, "list-item", {}, L), text(pid("li", 1), "One"),
    marker(S, "list", {}, I), marker(pid("t", 0), "list-item", {}, S), text(pid("t", 1), "Two"));
  out.list = over(e, { block: I, offset: 0 });
  // One undo gives the callout back as it was.
  e = mount(...intro, marker(C, "callout"), text(pid("c", 1), "Careful"), marker(pid("i", 0), "paragraph", {}, C), text(pid("i", 1), "Inside"));
  const before = outline(e);
  e.select({ anchor: { block: C, offset: 0 } });
  await press(el, "Backspace");
  const joined = outline(e);
  e.undo();
  out.undo = `${joined === before ? "unchanged" : "joined"} -> ${outline(e) === before ? "restored" : outline(e)}`;
  expect(out).toEqual({
    attrs: 'paragraph "IntroXful"\ncallout[tone=warn]\n  paragraph "One"\n  paragraph "Two"',
    nested: 'paragraph "Intro"\ndetails "QuoteXCareful"\n  details\n    paragraph "Inside"',
    both: 'paragraph "IntroXCareful"\ndetails\n  details\n    paragraph "Inside"',
    details: 'paragraph "IntroXWhy"\ndetails\n  paragraph "Hidden"',
    list: 'paragraph "IntroXOne"\nlist\n  list-item "Two"',
    undo: "joined -> restored",
  });
});

// A block is made again around what it holds only when its definition says it `stays`: one that
// does not lets its blocks go, as before (Julian 2026-12-24, 'Move to kit').
test("Backspace at the start of a block that does not stay lets what it holds go", async () => {
  const box = defineBlock("box", { contains: [blocks.paragraph.name] });
  editor = createEditor({ ...kit, definitions: [box], doc: doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Intro"),
    marker(pid("b", 0), "box"), text(pid("b", 1), "Careful"), marker(pid("i", 0), "paragraph", {}, pid("b", 0)), text(pid("i", 1), "Inside"),
  ) }).mount(el);
  editor.select({ anchor: { block: pid("b", 0), offset: 0 } });
  await press(el, "Backspace");
  expect(outline(editor)).toBe('paragraph "IntroCareful"\nparagraph "Inside"');
});

// The kit's Backspace on an empty own line is for a block that stays: one that does not is left to
// the editor, which lets what it holds go. One whose first block is an empty line over blocks too
// goes, and that block moves out (Julian 2026-12-24, 'Let the callout go').
test("Backspace on an empty own line: a block that does not stay lets go; one over another empty line goes, that one moving out", async () => {
  const box = defineBlock("box", { contains: [blocks.paragraph.name] });
  const shelf = defineBlock("shelf", { contains: [blocks.paragraph.name, "shelf"], stays: true });
  const run = async (...runs: Parameters<typeof doc>): Promise<string> => {
    editor?.destroy();
    el.replaceChildren();
    // Drawn with the text's place named, as the callout is, so the empty own line takes a caret.
    const lined = (def: typeof box) => view(def, (_attrs, ctx) => { const s = document.createElement("section"); ctx.text(s); return s; });
    const views = [...kit.views, lined(box), lined(shelf)];
    editor = createEditor({ ...kit, views, definitions: [box, shelf], doc: doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Intro"), ...runs) }).mount(el);
    editor.select({ anchor: { block: pid("h", 0), offset: 0 } });
    await press(el, "Backspace");
    return outline(editor);
  };
  expect([
    await run(marker(pid("h", 0), "box"), marker(pid("i", 0), "paragraph", {}, pid("h", 0)), text(pid("i", 1), "Inside")),
    await run(marker(pid("h", 0), "shelf"), marker(pid("n", 0), "shelf", {}, pid("h", 0)), marker(pid("i", 0), "paragraph", {}, pid("n", 0)), text(pid("i", 1), "Inside")),
    // Inside another block, what it holds moves out to that block, not to the top level.
    await run(marker(pid("o", 0), "shelf"), text(pid("o", 1), "Top"), marker(pid("h", 0), "shelf", {}, pid("o", 0)), marker(pid("n", 0), "shelf", {}, pid("h", 0)), marker(pid("i", 0), "paragraph", {}, pid("n", 0)), text(pid("i", 1), "Inside")),
  ]).toEqual(['paragraph "Intro"\nparagraph "Inside"', 'paragraph "Intro"\nshelf\n  paragraph "Inside"', 'paragraph "Intro"\nshelf "Top"\n  shelf\n    paragraph "Inside"']);
});

// Under a details, only a block that stays is made again when its own text joins the details' last
// line; one that does not lets what it holds go, as anywhere else.
test("Backspace at the start of a block that does not stay, under a details, joins its text and lets what it holds go", async () => {
  const box = defineBlock("box", { contains: [blocks.paragraph.name] });
  editor = createEditor({ ...kit, views: [...kit.views, view(box, (_attrs, ctx) => { const s = document.createElement("section"); ctx.text(s); return s; })], definitions: [box], doc: doc(
    marker(pid("d", 0), "details"), text(pid("d", 1), "Why"), marker(pid("o", 0), "paragraph", {}, pid("d", 0)), text(pid("o", 1), "One"),
    marker(pid("h", 0), "box"), text(pid("h", 1), "Careful"), marker(pid("i", 0), "paragraph", {}, pid("h", 0)), text(pid("i", 1), "Inside")) }).mount(el);
  editor.select({ anchor: { block: pid("h", 0), offset: 0 } });
  await press(el, "Backspace");
  expect(outline(editor)).toBe('details "Why"\n  paragraph "OneCareful"\nparagraph "Inside"');
});
