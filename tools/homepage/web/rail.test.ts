import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { affordances, type Annotation } from "@zettel/marginalia";
import { buildSlip, type SlipHandlers } from "./rail.ts";

// Mirrors region-editors.test.ts's installDom pattern: one shared jsdom realm for the whole
// file (a fresh `new JSDOM()` per test would create cross-realm classes that fail `instanceof`
// checks), reset per test via document.body.innerHTML.
let dom: JSDOM | undefined;
const installDom = (): void => {
  if (dom) return;
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(dom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (dom.window as any)[key];
  }
  (globalThis as any).document = dom.window.document;
};

const noopHandlers: SlipHandlers = { onSelect: () => {}, onReply: () => {}, onResolve: () => {} };

const comment: Annotation = {
  type: "comment",
  handle: "3.jA",
  resolved: false,
  deleted: false,
  replies: [{ author: "julian", handle: "4.jA", text: "hi there", blocks: [], reactions: [], deleted: false }],
  reactions: [],
  anchor: { from: 0, to: 5 },
  anchorText: "hello",
  affordances: affordances("comment"),
};

const gloss: Annotation = {
  type: "gloss",
  handle: "9.jA",
  variant: "gloss",
  anchor: { from: 10, to: 15 },
  anchorText: "world",
  bodyText: "a note about world",
  deleted: false,
  affordances: affordances("gloss"),
};

// Task 2.2 Step 2's assertion, driven directly against buildSlip rather than the full
// (layout-dependent, network-side-effecting) renderRail/main.ts — the facts file's preferred,
// least-fragile way to exercise "the rail renders both types, styled by type" headless.
test("the rail renders a comment slip and a gloss slip, styled by type", () => {
  installDom();
  const rail = document.createElement("div");
  rail.appendChild(buildSlip(comment, false, noopHandlers));
  rail.appendChild(buildSlip(gloss, false, noopHandlers));

  const commentSlip = rail.querySelector(".slip.comment");
  const glossSlip = rail.querySelector(".slip.gloss");
  assert.ok(commentSlip, "a .slip.comment is present");
  assert.ok(glossSlip, "a .slip.gloss is present");
  assert.equal(commentSlip!.classList.contains("gloss"), false, "comment slip is not also styled as a gloss");
  assert.equal(glossSlip!.classList.contains("comment"), false, "gloss slip is not also styled as a comment");
});

test("a comment slip keeps its full content: snip, replies, reply input, resolve button", () => {
  installDom();
  const el = buildSlip(comment, false, noopHandlers);
  assert.equal(el.querySelector(".snip")?.textContent, "hello");
  assert.equal(el.querySelector(".reply .who")?.textContent, "julian ");
  assert.ok(el.querySelector("input"), "comment slip has a reply input");
  assert.ok(el.querySelector("button"), "comment slip has a resolve button");
});

test("a gloss slip has NO reply input and NO react/resolve controls (affordance matrix)", () => {
  installDom();
  const el = buildSlip(gloss, false, noopHandlers);
  assert.equal(el.querySelector(".snip")?.textContent, "world");
  assert.equal(el.querySelector(".body")?.textContent, "a note about world");
  assert.equal(el.querySelector("input"), null, "gloss slip has no reply input");
  assert.equal(el.querySelector("button"), null, "gloss slip has no resolve/react button");
});

test("buildSlip adds the active class only when the annotation is the active one", () => {
  installDom();
  const active = buildSlip(comment, true, noopHandlers);
  const inactive = buildSlip(comment, false, noopHandlers);
  assert.ok(active.classList.contains("active"));
  assert.equal(inactive.classList.contains("active"), false);
});

test("clicking a slip invokes onSelect with the annotation's handle", () => {
  installDom();
  let selected: string | null = null;
  const el = buildSlip(gloss, false, { ...noopHandlers, onSelect: (h) => { selected = h; } });
  el.dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.equal(selected, gloss.handle);
});
