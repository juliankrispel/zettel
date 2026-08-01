// @vitest-environment jsdom
// M2.5 Task 8 — the code mark reaches the Editor facade, so a surface can bind
// Cmd/Ctrl+E to it without reaching through to the MountHandle. `bold()` and
// `italic()` are the precedent; this is the third of the same shape.
import { test, expect, beforeEach, afterEach } from "vitest";
import { attributesAt } from "@zettel/model";
import { createEditor } from "./editor.js";

let el: HTMLElement;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { el.remove(); });

test("editor.code() marks the selection and renders a <code>", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  e.selectAll();
  e.code();
  expect(el.querySelector("code")).not.toBeNull();
  expect(el.querySelector("code")!.textContent).toBe("hello");
  expect(attributesAt(e.doc, 1)["code"]).toBe(true);
});

test("editor.code() toggles back off, and one undo unwinds the toggle", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.code();
  e.selectAll(); e.code();
  expect(el.querySelector("code")).toBeNull();
  e.undo(); // undo the removal -> the mark is back
  expect(el.querySelector("code")).not.toBeNull();
});

test("editor.code() composes with bold: <strong><code>", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.bold();
  e.selectAll(); e.code();
  expect(el.querySelector("strong > code")).not.toBeNull();
});
