import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { arrayStore, marker, text, addMark, apply, tx, createAllocator, serializePositionId, type Doc, type PositionId } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { glossTextAt, mountGlossSlips } from "./gloss-slips.ts";
import { RegionEditors } from "./region-editors.ts";
import { buildGloss, buildEditGlossBody, buildRetractGloss } from "./gloss-command.ts";

// Unit tests for the words behind a gloss span inside a mounted region editor. Mirrors
// mark-decorations.test.ts's seed pattern (a hand-built one-paragraph Doc, no Client, no DOM).
const pid = (a: string, c: number): PositionId => ({ agent: a, counter: c });
const para = (t: string): Doc => ({ store: arrayStore([marker(pid("r", 0), "para"), text(pid("r", 1), t)]), markOps: [], unplaced: new Map() });

test("the LEGACY gloss form: the mark's value IS the slip text", () => {
  let d = para("hello world");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 1, 6, "gloss", pid("r", 100), "the slip words")));
  assert.equal(glossTextAt(d, 3), "the slip words");
});

test("the ISLAND gloss form: the mark's value is a handle, and the words come from the island body", () => {
  let d = para("hello world");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 1, 6, "gloss", pid("r", 101), "julian,42")));
  assert.equal(glossTextAt(d, 3, new Map([["julian,42", "the island's body"]])), "the island's body");
});

test("an offset outside every gloss mark has no slip text", () => {
  let d = para("hello world");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 1, 6, "gloss", pid("r", 100), "the slip words")));
  assert.equal(glossTextAt(d, 8), undefined);
});

// ---- the wiring pin ---------------------------------------------------------------------
// The defect Julian found is not in either function above — it is that a gloss inside a
// MOUNTED region editor has no words at all: the editor paints `markDecorations`'s className
// span (mark-decorations.ts) with no `data-g`, and chrome.html's own slip engine bound its
// listeners to the pre-mount DOM that `mountAll()` then threw away. So every test below runs
// the REAL path: real Doc -> real RegionEditors.mountAll -> real rendered decoration span ->
// a real dispatched event. A test that called `glossTextAt` directly would pass while the
// page stayed silent.

// One JSDOM realm per file, installed on globalThis the way region-editors.test.ts does (see
// its long comment: view-dom's mount.ts references bare globals, and a second realm's classes
// break `instanceof` inside jsdom's own dispatchEvent).
const MARKER_ID = { agent: "r", counter: 0 };
const TOKEN = serializePositionId(MARKER_ID);
let sharedDom: JSDOM | undefined;
const installDom = (): void => {
  if (sharedDom) return;
  sharedDom = new JSDOM("<div id=\"page\"></div>", { pretendToBeVisual: true, url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(sharedDom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (sharedDom.window as any)[key];
  }
  for (const key of ["Event", "EventTarget", "CustomEvent"]) (globalThis as any)[key] = (sharedDom.window as any)[key];
  (globalThis as any).window = sharedDom.window;
  (globalThis as any).document = sharedDom.window.document;
};

// A one-paragraph record with a LEGACY gloss over "hello", mounted as an editable region.
const mountRegion = (slip = "the slip words", now?: () => number) => {
  installDom();
  document.getElementById("glosscard")?.remove();
  document.body.innerHTML = `<div id="page"><p><span data-pos="${TOKEN}">hello world</span></p></div>`;
  let full: Doc = { store: arrayStore([marker(MARKER_ID, "para"), text(pid("r", 1), "hello world")]), markOps: [], unplaced: new Map() };
  full = apply(full, tx({ origin: "test", agent: "r" }, addMark(full, 1, 6, "gloss", pid("r", 100), slip)));
  const page = document.getElementById("page")!;
  const regions = new RegionEditors(page, () => full, () => {}, "julian", 500);
  regions.mountAll();
  mountSlips(page, (span) => regions.glossTextForSpan(span), now);
  return { page, regions, card: (): HTMLElement => document.getElementById("glosscard")! };
};

// Every engine binds a delegated `click` listener on `document`, which outlives its own test in
// the one shared realm. Tear the previous one down at each setup or a stale engine's hide()
// fights the live one over the same #glosscard.
let lastSlips: { destroy(): void } | undefined;
const mountSlips = (page: HTMLElement, textFor: (s: HTMLElement) => string | undefined, now?: () => number): void => {
  lastSlips?.destroy();
  lastSlips = mountGlossSlips(page, textFor, now);
};

const hover = (el: Element): void => { el.dispatchEvent(new (globalThis as any).MouseEvent("mouseover", { bubbles: true })); };
const click = (el: Element): void => { el.dispatchEvent(new (globalThis as any).MouseEvent("click", { bubbles: true })); };
const leave = (el: Element): void => { el.dispatchEvent(new (globalThis as any).MouseEvent("mouseout", { bubbles: true })); };

test("hovering a gloss inside a MOUNTED region editor shows its slip", () => {
  const { page, card } = mountRegion();
  const g = page.querySelector<HTMLElement>("[contenteditable='true'] .gloss");
  assert.ok(g, "the mounted editor rendered a .gloss decoration span");
  assert.equal(g!.textContent, "hello");
  hover(g!);
  assert.equal(card().textContent, "the slip words");
  assert.ok(card().classList.contains("on"));
});

test("the slip survives typing in the region — the words are resolved at hover time, not bound at mount", () => {
  const { page, regions, card } = mountRegion();
  regions.debugType(TOKEN, "!"); // rebuilds the block's inline subtree: any per-element binding dies here
  const g = page.querySelector<HTMLElement>("[contenteditable='true'] .gloss")!;
  hover(g);
  assert.equal(card().textContent, "the slip words");
});

// chrome.html's tap-safe rule, preserved: on a touch device a tap fires focus (which shows the
// card) and THEN click, so a click inside the window must not undo the show; only a deliberate
// later click closes it. The clock is injectable purely so the far side of the window is
// testable — a real hover/click pair cannot be made to straddle 400ms deterministically.
test("a click inside the tap-safe window leaves the slip up", () => {
  let t = 1000;
  const { page, card } = mountRegion("the slip words", () => t);
  const g = page.querySelector<HTMLElement>("[contenteditable='true'] .gloss")!;
  hover(g);
  t += 100;
  click(g);
  assert.ok(card().classList.contains("on"));
});

test("a deliberate click after the tap-safe window closes the slip", () => {
  let t = 1000;
  const { page, card } = mountRegion("the slip words", () => t);
  const g = page.querySelector<HTMLElement>("[contenteditable='true'] .gloss")!;
  hover(g);
  t += 401;
  click(g);
  assert.ok(!card().classList.contains("on"));
});

// ONE gloss with formatting inside it does not render as one span: the decoration classes
// differ across the formatted stretch, so `gloss` / `em gloss` / `gloss` come out as ADJACENT
// SIBLINGS (verified against the real mount below, not assumed). Crossing that boundary fires
// mouseout on one piece and mouseover on the next — so a naive hide-on-mouseout blinks the card
// off and on again as the reader's pointer travels a single glossed phrase.
test("crossing formatting inside one gloss does not blink the slip", () => {
  installDom();
  document.getElementById("glosscard")?.remove();
  document.body.innerHTML = `<div id="page"><p><span data-pos="${TOKEN}">hello world</span></p></div>`;
  let full: Doc = { store: arrayStore([marker(MARKER_ID, "para"), text(pid("r", 1), "hello world")]), markOps: [], unplaced: new Map() };
  full = apply(full, tx({ origin: "test", agent: "r" }, addMark(full, 1, 6, "gloss", pid("r", 100), "the slip words")));
  full = apply(full, tx({ origin: "test", agent: "r" }, addMark(full, 2, 4, "em", pid("r", 101), "")));
  const page = document.getElementById("page")!;
  const regions = new RegionEditors(page, () => full, () => {}, "julian", 500);
  regions.mountAll();
  mountSlips(page, (span) => regions.glossTextForSpan(span));
  const pieces = [...page.querySelectorAll<HTMLElement>("[contenteditable='true'] .gloss")];
  assert.ok(pieces.length >= 2, `one gloss, several spans (got ${pieces.length}: ${pieces.map((p) => p.className)})`);
  hover(pieces[0]!);
  assert.ok(document.getElementById("glosscard")!.classList.contains("on"));
  // the pointer travels from the first piece onto the next — it never leaves the gloss
  pieces[0]!.dispatchEvent(new (globalThis as any).MouseEvent("mouseout", { bubbles: true, relatedTarget: pieces[1]! }));
  assert.ok(document.getElementById("glosscard")!.classList.contains("on"), "still up: same gloss, next piece");
  hover(pieces[1]!);
  assert.equal(document.getElementById("glosscard")!.textContent, "the slip words");
});

// Found in a real browser, invisible to every pin above: main.ts's `runHomepageScript()` does
// `document.getElementById("glosscard")?.remove()` on EVERY render and chrome.html's own IIFE
// then appends a FRESH card. An engine that captured the card element once (at mount) spends
// the rest of the session writing into a detached node — the hover "works", and nothing shows.
test("the card is re-found per show — a render that replaces #glosscard does not mute the slip", () => {
  const { page, card } = mountRegion();
  const g = (): HTMLElement => page.querySelector<HTMLElement>("[contenteditable='true'] .gloss")!;
  hover(g());
  leave(g());
  card().remove();                                   // exactly what runHomepageScript() does...
  const fresh = document.createElement("div");
  fresh.id = "glosscard";
  document.body.appendChild(fresh);                  // ...and then chrome.html appends its own
  hover(g());
  assert.equal(document.getElementById("glosscard")!.textContent, "the slip words");
  assert.ok(document.getElementById("glosscard")!.classList.contains("on"));
});

// An island gloss mounted as an editable region, with the full doc kept in a box so the test
// can edit the gloss BODY afterwards without re-rendering or remounting anything.
const mountIslandGloss = (words: string) => {
  registerGlossIsland();
  installDom();
  document.getElementById("glosscard")?.remove();
  document.body.innerHTML = `<div id="page"><p><span data-pos="${TOKEN}">hello world</span></p></div>`;
  const alloc = createAllocator("julian", 900);
  let full: Doc = { store: arrayStore([marker(MARKER_ID, "para"), text(pid("r", 1), "hello world")]), markOps: [], unplaced: new Map() };
  const { txn, handle } = buildGloss(full, "julian", alloc, 1, 6, words);
  full = apply(full, txn);
  const page = document.getElementById("page")!;
  let regions = new RegionEditors(page, () => full, () => {}, "julian", 500);
  regions.mountAll();
  mountSlips(page, (span) => regions.glossTextForSpan(span));
  return {
    page, handle, alloc,
    editBody: (t: string): void => { full = apply(full, buildEditGlossBody(full, "julian", alloc, handle, t)); },
    retract: (): void => { full = apply(full, buildRetractGloss(full, "julian", alloc, handle)); },
    // what renderPage does after a record-level op: tear the editors down and mount afresh
    remount: (): void => { regions.destroyAll(); regions = new RegionEditors(page, () => full, () => {}, "julian", 500); regions.mountAll(); },
    span: (): HTMLElement | null => page.querySelector<HTMLElement>("[contenteditable='true'] .gloss"),
    card: (): HTMLElement => document.getElementById("glosscard")!,
  };
};

test("the ISLAND gloss form resolves through the mount too — the words come from the island's body", () => {
  const g = mountIslandGloss("the island's words");
  hover(g.span()!);
  assert.equal(g.card().textContent, "the island's words");
});

// Reported by Julian against the live record: "a lot of the preexisting glosses now just come up
// empty". Root cause was NOT here — region-doc.ts dropped `remove` mark ops from the sub-doc, so
// a RETRACTED gloss still folded live inside the editor and this engine dutifully resolved its
// (empty) island body into the card. Four such glosses existed in the record, all created by the
// affordance and retracted before their bodies were ever written. Pinned from this end too,
// because this is the surface where it was seen.
test("a RETRACTED gloss paints no anchor and shows no card", () => {
  const g = mountIslandGloss("doomed words");
  assert.ok(g.span(), "painted while live");
  g.retract();
  g.remount();
  assert.equal(g.page.querySelector("[contenteditable='true'] .gloss"), null, "no anchor after retraction");
  assert.ok(!document.getElementById("glosscard")?.classList.contains("on"));
});

test("editing the gloss body changes the slip with NO remount — the words are read at hover time", () => {
  const g = mountIslandGloss("first words");
  hover(g.span()!);
  assert.equal(g.card().textContent, "first words");
  g.editBody("second words"); // record-level edit only: no renderPage, no mountAll, same DOM
  // A real second look is leave-then-enter; a bare repeat mouseover while the card is already up
  // for THIS span is deliberately a no-op (it would re-place the card on every pointer twitch).
  leave(g.span());
  hover(g.span()!);
  assert.equal(g.card().textContent, "second words");
});
