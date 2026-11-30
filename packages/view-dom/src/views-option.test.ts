// @vitest-environment jsdom
import { test, expect, afterEach } from "vitest";
import { doc, marker, island, pid, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { render, renderInert } from "./render.js";
import { reconcile } from "./reconcile.js";
import { mount, type MountHandle } from "./mount.js";
import type { IslandViews } from "./islands/island-view.js";

// `views` is a value handed to each entry point. The island type below is registered nowhere,
// so a view reaches the DOM only through the option.

const NOTE_ID = pid("note", 0);
const NOTE_ZID = `${NOTE_ID.peer}:${NOTE_ID.counter}`;
const views: IslandViews = { "x-note": { render: () => document.createElement("aside") } };

const noteDoc = (type = "x-note"): Doc =>
  doc(marker(pid("p", 0), "paragraph"), island(NOTE_ID, type, {}, {}));

let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; });

test("render(doc, tree, { views }) draws the view, and core stamps data-z-island on it", () => {
  const d = noteDoc();
  const { root } = render(d, project(d), { views });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
});

test("reconcile(root, tree, prev, doc, { views }) draws the view, and core stamps data-z-island on it", () => {
  const d = noteDoc();
  const root = document.createElement("div");
  reconcile(root, project(d), undefined, d, { views });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
});

test("mount(root, doc, { views }) draws the view, and core stamps data-z-island on it", () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, noteDoc(), { views });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
  root.remove();
});

test("renderInert(doc, tree, { views }) draws the view", () => {
  const d = noteDoc();
  expect(renderInert(d, project(d), { views }).querySelectorAll("aside").length).toBe(1);
});

test("without views, no entry point draws the island's view", () => {
  const d = noteDoc();
  expect(render(d, project(d)).root.querySelectorAll("aside").length).toBe(0);
  expect(renderInert(d, project(d)).querySelectorAll("aside").length).toBe(0);
  const rec = document.createElement("div");
  reconcile(rec, project(d), undefined, d);
  expect(rec.querySelectorAll("aside").length).toBe(0);
  const root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, d);
  expect(root.querySelectorAll("aside").length).toBe(0);
  root.remove();
});

test("core stamps contenteditable=\"false\" on the element a view returns, even a bare <aside>", () => {
  const d = noteDoc();
  const { root } = render(d, project(d), { views });
  expect(root.querySelector("aside")!.getAttribute("contenteditable")).toBe("false");
});

test("an island type named like an Object.prototype member, with no view, draws the placeholder and does not throw", () => {
  const d = noteDoc("constructor");
  const { root } = render(d, project(d), { views });
  expect(root.querySelectorAll("aside").length).toBe(0);
  expect(root.textContent).toBe("￼");
});
