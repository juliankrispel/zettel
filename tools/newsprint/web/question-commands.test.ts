// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { cellKey, tableIsland } from "@zettel/island-table";
import { attributesAt, createAllocator, doc, docAtPath, marker, offsetOf, parsePositionId, pid, text } from "@zettel/model";
import { createQuestionStructureCommands } from "./question-commands.ts";
import { createQuestionAuthorCommands } from "./question-tools.tsx";

let editor: Editor | null = null;
afterEach(() => { editor?.destroy(); editor = null; document.body.replaceChildren(); });

const selectEnd = (element: HTMLElement): void => {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

test("inserting a question creates one editable ruled shape and undo/redo treats it as one gesture", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 100);
  editor = createEditor({ agent: "me", alloc, doc: doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "Before")) }).mount(host);
  const paragraph = host.querySelector<HTMLElement>("p")!;
  selectEnd(paragraph);

  const inserted = createQuestionStructureCommands({ editor: () => editor, alloc }).insertQuestion(paragraph.id);
  const card = document.getElementById(inserted.questionKey)!;
  expect(card.getAttribute("data-z-question")).toBe("open");
  expect(card.textContent).toContain("What should we decide?");
  expect([...card.querySelectorAll('[data-z-option="true"]')].map((option) => option.textContent)).toEqual([
    expect.stringContaining("Option 1"), expect.stringContaining("Option 2"),
  ]);
  const questionOffset = offsetOf(editor.doc, inserted.question)!;
  expect(attributesAt(editor.doc, questionOffset)["kind"]).toBe("question");

  editor.undo();
  expect(host.querySelector("[data-z-question]")).toBeNull();
  editor.redo();
  expect(host.querySelector("[data-z-question]")).not.toBeNull();
});

test("the same command creates a question inside a table cell and keeps the write path-scoped", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 200);
  const island = pid("table", 0), row = pid("row", 0), column = pid("column", 0);
  const slotId = cellKey(row, column);
  const cell = doc(marker(pid("cell", 0), "paragraph"), text(pid("cell", 1), "Before"));
  editor = createEditor({
    agent: "me", alloc,
    doc: doc(marker(pid("outer", 0), "paragraph"), tableIsland(island, [row], [column], { [slotId]: cell })),
  }).mount(host);
  const paragraph = host.querySelector<HTMLElement>("td p")!;
  selectEnd(paragraph);

  const inserted = createQuestionStructureCommands({ editor: () => editor, alloc }).insertQuestion(paragraph.id);
  expect(host.querySelector("td [data-z-question]")).not.toBeNull();
  const slot = docAtPath(editor.doc, [{ islandId: island, slotId }]);
  expect(attributesAt(slot, offsetOf(slot, inserted.question)!)["kind"]).toBe("question");
  expect(offsetOf(editor.doc, inserted.question)).toBeNull();
});

test("question author controls add, recommend, remove, and convert through undoable editor transactions", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const alloc = createAllocator("me", 300);
  editor = createEditor({ agent: "me", alloc, doc: doc(marker(pid("base", 0), "paragraph")) }).mount(host);
  const paragraph = host.querySelector<HTMLElement>("p")!;
  selectEnd(paragraph);
  const inserted = createQuestionStructureCommands({ editor: () => editor, alloc }).insertQuestion(paragraph.id);
  const commands = createQuestionAuthorCommands({ editor: () => editor, alloc });
  const base = { question: inserted.question, optionsList: inserted.optionsList, options: inserted.options };

  commands.addOption(base);
  const optionEls = [...host.querySelectorAll<HTMLElement>('[data-z-option="true"]')];
  expect(optionEls).toHaveLength(3);
  const third = parsePositionId(optionEls[2]!.id);

  commands.recommend({ ...base, option: inserted.options[1] });
  expect(attributesAt(editor.doc, offsetOf(editor.doc, inserted.options[1]!)!)["recommended"]).toBe(true);
  expect(host.querySelectorAll('[data-z-recommended="true"]')).toHaveLength(1);

  commands.removeOption({ ...base, options: [...inserted.options, third], option: third });
  expect(host.querySelectorAll('[data-z-option="true"]')).toHaveLength(2);
  editor.undo();
  expect(host.querySelectorAll('[data-z-option="true"]')).toHaveLength(3);

  commands.convertToList(base);
  expect(host.querySelector("[data-z-question]")).toBeNull();
  editor.undo();
  expect(host.querySelector("[data-z-question]")).not.toBeNull();
});
