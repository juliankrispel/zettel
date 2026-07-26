import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { affordances, type Annotation } from "@zettel/marginalia";
import { anchorTop, buildSlip, type SlipHandlers } from "./rail.ts";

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

const noopHandlers: SlipHandlers = { onSelect: () => {} };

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

// Task 2.3: the panel (panel.ts) is now the full actionable surface -- the slip is a compact
// OPENER only. Neither type's slip carries a reply input or an action button any more (those
// moved into the panel); a click just opens it.
test("a comment slip is a compact opener: snip + a replies preview, no input, no buttons", () => {
  installDom();
  const el = buildSlip(comment, false, noopHandlers);
  assert.equal(el.querySelector(".snip")?.textContent, "hello");
  assert.equal(el.querySelector(".preview")?.textContent, "hi there", "sole reply's text previewed");
  assert.equal(el.querySelector("input"), null, "no reply input on the slip -- it lives in the panel now");
  assert.equal(el.querySelector("button"), null, "no resolve/retract button on the slip -- it lives in the panel now");
});

test("a gloss slip is a compact opener: snip + bodyText preview, no input, no buttons", () => {
  installDom();
  const el = buildSlip(gloss, false, noopHandlers);
  assert.equal(el.querySelector(".snip")?.textContent, "world");
  assert.equal(el.querySelector(".preview")?.textContent, "a note about world");
  assert.equal(el.querySelector("input"), null, "gloss slip has no reply input");
  assert.equal(el.querySelector("button"), null, "gloss slip has no resolve/react/retract button");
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
  const el = buildSlip(gloss, false, { onSelect: (h) => { selected = h; } });
  el.dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.equal(selected, gloss.handle);
});

// ---- anchorTop: the rail's vertical measurement ------------------------------------------
// A COLLAPSED Range is only SOMETIMES measurable in Blink; the SAME range widened to cover the
// anchored text always is. Measured in real Chromium 2026-07-26 against the homepage surface
// (butler :4400 over a copy of the record), two live comment anchors:
//
//   "single continuous sequence of positions" -- startContainer is a text node holding one
//     collapsed space (length 1), point at its end. Span range: {top: 458.98, height: 30}.
//     Collapsed: {top: 0, width: 0, height: 0}, and getClientRects().length === 0 at BOTH
//     offset 0 and offset 1 -- a node that paints no box has no caret box either.
//   "begins from the opposite promise" -- startContainer is "So Zettel " (length 10). Span
//     range: {top: 1724}. Collapsed: 1 client rect at EVERY offset 0..10, top 1723.88.
//
// So the defect was never "all cards measure 0": it was that anchors beginning just after a
// mark boundary -- where the preceding space is a text node of its own -- measured 0 while
// their neighbours in ordinary text measured correctly. Being right most of the time is what
// hid it.
//
// jsdom has no layout -- every rect is zero and `Range.getBoundingClientRect` is absent
// entirely -- so a plain jsdom assertion here would pass for BOTH implementations. This fake is
// therefore the subject under test: it reproduces that one measured asymmetry (unmeasurable
// when collapsed, measurable as a span) and nothing else.
const TEXT_TOP = 460; // the anchored text's line top
const PARA_TOP = 448; // the containing <p>'s own top -- deliberately different from TEXT_TOP
const installBlinkRangeModel = (): void => {
  const proto = (dom!.window as any).Range.prototype;
  proto.getClientRects = function (this: Range) {
    return this.collapsed ? [] : [{ top: TEXT_TOP, left: 98, width: 390, height: 30 }];
  };
  proto.getBoundingClientRect = function (this: Range) {
    return this.collapsed
      ? { top: 0, left: 0, width: 0, height: 0 }
      : { top: TEXT_TOP, left: 98, width: 390, height: 30 };
  };
};

// jsdom gives every element an all-zero rect too, so the <p> is stubbed at its own distinct top:
// a fallback that returned 0 must not be able to masquerade as a correct element measurement.
const anchoredParagraph = (): Text => {
  document.body.innerHTML = "<p>Zettel is a rich text framework built on one idea.</p>";
  const p = document.querySelector("p")!;
  (p as any).getBoundingClientRect = () => ({ top: PARA_TOP, left: 98, width: 390, height: 30 });
  return p.firstChild as Text;
};

test("anchorTop measures the anchor's SPAN, not a caret at its start (a collapsed Range has no client rects in Blink)", () => {
  installDom();
  installBlinkRangeModel();
  const text = anchoredParagraph();

  // Prove the fixture before the property: the fake really does model Blink's asymmetry, so a
  // pass below cannot be an assertion against an accidentally-zero rect.
  const caret = document.createRange();
  caret.setStart(text, 12);
  caret.setEnd(text, 12);
  assert.equal(caret.getClientRects().length, 0, "fixture: a collapsed range has no client rects");
  assert.equal(caret.getBoundingClientRect().top, 0, "fixture: a collapsed range measures 0");

  assert.equal(anchorTop({ node: text, k: 12 }, { node: text, k: 22 }), TEXT_TOP);
});

test("anchorTop falls back to the containing element for a degenerate anchor (from === to) -- never 0", () => {
  installDom();
  installBlinkRangeModel();
  const text = anchoredParagraph();
  assert.equal(anchorTop({ node: text, k: 12 }, { node: text, k: 12 }), PARA_TOP);
});

test("anchorTop returns null when the points cannot form a range, so the caller can skip the card", () => {
  installDom();
  installBlinkRangeModel();
  const text = anchoredParagraph();
  assert.equal(anchorTop({ node: text, k: 999 }, { node: text, k: 999 }), null);
});
