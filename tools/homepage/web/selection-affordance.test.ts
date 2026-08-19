import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { arrayStore, marker, text, apply, createAllocator, serializePositionId, type Doc } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { readGlosses } from "@zettel/marginalia";
import { buildGloss } from "./gloss-command.ts";
import { spanOf, resolveSelectionRange, mountSelectionAffordance } from "./selection-affordance.ts";

registerGlossIsland();

// Mirrors region-editors.test.ts's / panel.test.ts's installDom pattern: one shared jsdom realm
// for the whole file, reset per test via document.body.innerHTML.
let dom: JSDOM | undefined;
const installDom = (): void => {
  if (dom) return;
  dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(dom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (dom.window as any)[key];
  }
  for (const key of ["Event", "EventTarget", "CustomEvent", "MouseEvent"]) {
    if (key in dom.window) (globalThis as any)[key] = (dom.window as any)[key];
  }
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
};

const MARKER_ID = { agent: "r", counter: 0 };
const TOKEN = serializePositionId(MARKER_ID);

// A page whose only addressable block is "the quick fox" under one `[data-pos]` span -- and,
// critically, NO `RegionEditors` instance is ever constructed in this file. That's the point:
// `resolveSelectionRange`'s signature has no `regions`/focused-range parameter at all, so there
// is no way for gloss creation built on it to gate on one.
const setupPage = (): { doc: Doc; span: HTMLElement } => {
  installDom();
  document.body.innerHTML = `<div id="page"><p><span data-pos="${TOKEN}">the quick fox</span></p></div>`;
  const docModel: Doc = {
    store: arrayStore([marker(MARKER_ID, "para"), text({ agent: "r", counter: 1 }, "the quick fox")]),
    markOps: [],
    unplaced: new Map(),
  };
  return { doc: docModel, span: document.querySelector("span")! };
};

// ---- Test 1 (THE DECISIVE PIN): a reading selection creates a gloss at the mapped offsets ---

test("Test 1 (decisive pin): a selection made while reading -- no focused region editor anywhere in scope -- resolves and creates a gloss at the correctly mapped offsets, never refusing", () => {
  const { doc, span } = setupPage();
  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4); // "quick"
  range.setEnd(textNode, 9);

  const resolved = resolveSelectionRange(doc, range);
  assert.ok(!("error" in resolved), "a real selection over addressable text must resolve, never refuse-with-a-flash");
  const { from, to } = resolved as { from: number; to: number };
  // "the quick fox": content starts right after the block marker (record offset 1), so
  // "quick" (DOM chars 4..9) maps to record offsets 5..10.
  assert.deepEqual({ from, to }, { from: 5, to: 10 });

  const alloc = createAllocator("julian");
  const { txn, handle } = buildGloss(doc, "julian", alloc, from, to, "");
  const applied = apply(doc, txn);
  const gloss = readGlosses(applied).find((g) => g.handle === handle);
  assert.ok(gloss, "gloss created from a plain reading selection -- no refusal, no no-op");
  assert.deepEqual(gloss!.anchor, { from, to }, "gloss anchored at EXACTLY the offsets the selection resolved to");
  assert.equal(gloss!.bodyText, "", "created with an EMPTY body -- never the old placeholder filler text");
});

test("resolveSelectionRange refuses a collapsed/empty selection with an honest error, not a silent no-op", () => {
  const { doc, span } = setupPage();
  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4);
  range.setEnd(textNode, 4); // collapsed: a === b
  const resolved = resolveSelectionRange(doc, range);
  assert.ok("error" in resolved, "a collapsed selection is refused with an honest error");
});

test("resolveSelectionRange clamps to a single block, mirroring the old comment-only clamp", () => {
  installDom();
  const T2 = serializePositionId({ agent: "r", counter: 20 });
  document.body.innerHTML =
    `<div id="page"><p><span data-pos="${TOKEN}">the quick fox</span></p><p><span data-pos="${T2}">jumps</span></p></div>`;
  const doc: Doc = {
    store: arrayStore([
      marker(MARKER_ID, "para"), text({ agent: "r", counter: 1 }, "the quick fox"),
      marker({ agent: "r", counter: 20 }, "para"), text({ agent: "r", counter: 21 }, "jumps"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  const spans = document.querySelectorAll("span");
  const range = document.createRange();
  range.setStart(spans[0]!.firstChild!, 4);
  range.setEnd(spans[1]!.firstChild!, 2);
  const resolved = resolveSelectionRange(doc, range);
  assert.ok("error" in resolved, "a selection spanning two blocks is refused, not silently truncated");
});

// ---- Test 2: the affordance itself (mouseup trigger, both actions, slip styling, hide) ------

test("Test 2: the affordance appears on mouseup over a real selection, offers Comment and Gloss, carries the slip-family class, and hides once the selection collapses", () => {
  const { span } = setupPage();
  const pageEl = document.getElementById("page")!;
  const affordance = mountSelectionAffordance(pageEl, (node) => spanOf(node) !== null, { onComment: () => {}, onGloss: () => {} });
  document.body.appendChild(affordance.el);

  assert.ok(affordance.el.classList.contains("slip"), "reads as the slip family, not browser chrome (structure/class, not colours)");
  assert.equal(affordance.el.hidden, true, "hidden until a real selection exists");

  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  pageEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  assert.equal(affordance.el.hidden, false, "shown on mouseup over a real (non-collapsed) selection");
  const actions = [...affordance.el.querySelectorAll("button")].map((b) => b.textContent);
  assert.ok(actions.includes("Comment"), "offers a Comment action");
  assert.ok(actions.includes("Gloss"), "offers a Gloss action");

  sel.removeAllRanges(); // collapse the selection
  document.dispatchEvent(new Event("selectionchange"));
  assert.equal(affordance.el.hidden, true, "hidden once the selection collapses (selectionchange listener)");
});

test("clicking the Gloss action invokes onGloss with the current range and hides the affordance", () => {
  const { span } = setupPage();
  const pageEl = document.getElementById("page")!;
  let seen: Range | null = null;
  const affordance = mountSelectionAffordance(pageEl, (node) => spanOf(node) !== null, {
    onComment: () => {},
    onGloss: (r) => { seen = r; },
  });
  document.body.appendChild(affordance.el);

  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4);
  range.setEnd(textNode, 9);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  pageEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  assert.equal(affordance.el.hidden, false);

  const glossBtn = [...affordance.el.querySelectorAll("button")].find((b) => b.textContent === "Gloss")!;
  glossBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

  assert.ok(seen, "onGloss was invoked, not refused");
  assert.equal((seen as unknown as Range).toString(), "quick");
  assert.equal(affordance.el.hidden, true, "the affordance hides itself after the action");
});
