import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { arrayStore, marker, text, apply, createAllocator, serializePositionId, type Doc, type Transaction } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { readGlosses } from "@zettel/marginalia";
import { createSelectionActions, type SelectionActionDeps } from "./selection-actions.ts";

registerGlossIsland();

// Mirrors selection-affordance.test.ts's installDom/setupPage pattern: one shared jsdom realm,
// a page whose only addressable block is "the quick fox" under one `[data-pos]` span -- and,
// critically, NO `RegionEditors` instance, no focused editor, no region/focus source of ANY
// kind anywhere in this file. That absence is the point of the pin below: `SelectionActionDeps`
// has no focus/region/editor member at all, so there is nothing for a reintroduced
// `regions?.focusedRange()`-style gate to read even if someone tried to add one back inside
// `createSelectionActions`.
let dom: JSDOM | undefined;
const installDom = (): void => {
  if (dom) return;
  dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(dom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (dom.window as any)[key];
  }
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
};

const MARKER_ID = { agent: "r", counter: 0 };
const TOKEN = serializePositionId(MARKER_ID);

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

// A spy-recording deps builder: real doc, real allocator, real builder output flow through --
// only the side-effect edges (commit/open/flash) are spied.
const spyDeps = (doc: Doc): SelectionActionDeps & {
  readonly commits: Transaction[];
  readonly opened: string[];
  readonly comments: { from: number; to: number }[];
  readonly flashes: string[];
} => {
  const commits: Transaction[] = [];
  const opened: string[] = [];
  const comments: { from: number; to: number }[] = [];
  const flashes: string[] = [];
  return {
    getDoc: () => doc,
    agent: "julian",
    alloc: () => createAllocator("julian"),
    commitGloss: (txn) => commits.push(txn),
    comment: (from, to) => { comments.push({ from, to }); return "comment-handle"; },
    openGlossForEditing: (handle) => opened.push(handle),
    flash: (msg) => flashes.push(msg),
    clearSelection: () => {},
    commits, opened, comments, flashes,
  };
};

// ---- Test 1 (THE DECISIVE END-TO-END PIN) -----------------------------------------------

test("Test 1 (decisive pin): onGloss on a reading selection -- no region editor, no focus source anywhere in scope -- commits a gloss anchored at the mapped offsets, opens its panel, never flashes", () => {
  const { doc, span } = setupPage();
  const deps = spyDeps(doc);
  const actions = createSelectionActions(deps);

  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4); // "quick"
  range.setEnd(textNode, 9);

  actions.onGloss(range);

  assert.equal(deps.flashes.length, 0, "a reading selection must never be refused with a flash");
  assert.equal(deps.commits.length, 1, "commitGloss called exactly once");
  const txn = deps.commits[0]!;

  // "the quick fox": content starts right after the block marker (record offset 1), so
  // "quick" (DOM chars 4..9) maps to record offsets 5..10 -- same mapping selection-
  // affordance.test.ts's decisive pin asserts for resolveSelectionRange directly.
  const applied = apply(doc, txn);
  const glosses = readGlosses(applied);
  assert.equal(glosses.length, 1, "exactly one gloss created");
  const gloss = glosses[0]!;
  assert.deepEqual(gloss.anchor, { from: 5, to: 10 }, "gloss mark anchors exactly the mapped [from, to)");
  assert.equal(gloss.bodyText, "", "created with an empty body");

  assert.equal(deps.opened.length, 1, "openGlossForEditing called exactly once");
  assert.equal(deps.opened[0], gloss.handle, "opened with the SAME handle the committed transaction created");
});

test("onGloss refuses a collapsed selection with flash and never commits", () => {
  const { doc, span } = setupPage();
  const deps = spyDeps(doc);
  const actions = createSelectionActions(deps);

  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4);
  range.setEnd(textNode, 4); // collapsed

  actions.onGloss(range);

  assert.equal(deps.commits.length, 0, "no gloss committed for a collapsed selection");
  assert.equal(deps.opened.length, 0, "no panel opened for a collapsed selection");
  assert.equal(deps.flashes.length, 1, "a collapsed selection is refused with an honest flash");
});

// ---- Test 2: the comment path resolves the same way and calls `comment` -----------------

test("onComment resolves the same mapped range and calls comment(from, to), never flashes", () => {
  const { doc, span } = setupPage();
  const deps = spyDeps(doc);
  const actions = createSelectionActions(deps);

  const textNode = span.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4); // "quick"
  range.setEnd(textNode, 9);

  actions.onComment(range);

  assert.equal(deps.flashes.length, 0, "a real selection must resolve, not refuse");
  assert.deepEqual(deps.comments, [{ from: 5, to: 10 }], "comment called with the SAME mapped offsets as gloss creation");
});

test("onComment refuses a selection spanning two blocks, mirroring resolveSelectionRange's clamp", () => {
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
  const deps = spyDeps(doc);
  const actions = createSelectionActions(deps);

  const spans = document.querySelectorAll("span");
  const range = document.createRange();
  range.setStart(spans[0]!.firstChild!, 4);
  range.setEnd(spans[1]!.firstChild!, 2);

  actions.onComment(range);

  assert.equal(deps.comments.length, 0, "a cross-block selection is refused, not silently truncated");
  assert.equal(deps.flashes.length, 1, "refused with an honest flash");
});
