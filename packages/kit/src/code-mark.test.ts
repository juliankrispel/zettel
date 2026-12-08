// @vitest-environment jsdom
// M2.5 Task 8 — the code mark through the Editor facade: `editor.run(toggleMark(defaultMarks.code))`,
// so a surface can bind Cmd/Ctrl+E to it without reaching through to the MountHandle.
import { test, expect, beforeEach, afterEach } from "vitest";
import { attributesAt } from "@zettel/model";
import { kit, marks as defaultMarks } from "./index.js";
import { createEditor, toggleMark } from "@zettel/editor";

let el: HTMLElement;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { el.remove(); });

test("toggleMark(code) marks the selection and renders a <code>", () => {
  const e = createEditor(kit);
  e.mount(el);
  e.type("hello");
  e.selectAll();
  e.run(toggleMark(defaultMarks.code));
  expect(el.querySelector("code")).not.toBeNull();
  expect(el.querySelector("code")!.textContent).toBe("hello");
  expect(attributesAt(e.doc, 1)["code"]).toBe(true);
});

test("toggleMark(code) toggles back off, and one undo unwinds the toggle", () => {
  const e = createEditor(kit);
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.run(toggleMark(defaultMarks.code));
  e.selectAll(); e.run(toggleMark(defaultMarks.code));
  expect(el.querySelector("code")).toBeNull();
  e.undo(); // undo the removal -> the mark is back
  expect(el.querySelector("code")).not.toBeNull();
});

test("toggleMark(code) composes with bold: <strong><code>", () => {
  const e = createEditor(kit);
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.run(toggleMark(defaultMarks.bold));
  e.selectAll(); e.run(toggleMark(defaultMarks.code));
  expect(el.querySelector("strong > code")).not.toBeNull();
});
