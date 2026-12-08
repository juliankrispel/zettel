// @vitest-environment jsdom
// #region test
import { afterEach, expect, test } from "vitest";
import { project, type Editor } from "@zettel/editor";
import { outline, press } from "@zettel/editor/testing";
import { fromMarkdown } from "@zettel/kit";
import { createCalloutEditor } from "../index.js";

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

test("Mod-Shift-c makes a callout, and Enter at its end a paragraph inside it", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  editor = createCalloutEditor({ doc: fromMarkdown("Careful now") }).mount(el);

  // The top-level blocks, each with its `id`, to put the caret in one.
  const [first] = project(editor.doc, undefined, { schema: editor.schema }).children;
  if (first?.kind !== "block") throw new Error("no first block");
  editor.select({ anchor: { block: first.id, offset: "Careful now".length } });

  await press(el, "Mod-Shift-c");
  await press(el, "Enter");
  expect(outline(editor)).toBe('callout "Careful now"\n  paragraph');
});
// #endregion
