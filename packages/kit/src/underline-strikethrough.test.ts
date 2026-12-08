// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { attributesAt } from "@zettel/model";
import { kit, marks as defaultMarks } from "./index.js";
import { createEditor, toggleMark } from "@zettel/editor";

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => root.remove());

test("toggleMark(underline) marks the selection and renders <u>", () => {
  const editor = createEditor(kit).mount(root);
  editor.type("under");
  editor.selectAll();
  editor.run(toggleMark(defaultMarks.underline));

  expect(root.querySelector("u")?.textContent).toBe("under");
  expect(attributesAt(editor.doc, 1)["underline"]).toBe(true);
});

test("toggleMark(strikethrough) marks the selection and renders semantic <s>, not deletion <del>", () => {
  const editor = createEditor(kit).mount(root);
  editor.type("gone");
  editor.selectAll();
  editor.run(toggleMark(defaultMarks.strikethrough));

  expect(root.querySelector("s")?.textContent).toBe("gone");
  expect(root.querySelector("del")).toBeNull();
  expect(attributesAt(editor.doc, 1)["strikethrough"]).toBe(true);
});
