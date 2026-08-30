import { test, expect } from "vitest";
import { blocksToHtml } from "./index.js";
import type { ReplyBlock } from "./index.js";

// Task 8 (margin-questions spec §5): blocksToHtml grows three margin-question renderings --
// question (plain paragraph, no special wrapper -- "the turn's container gains nothing"),
// option (a tappable row with the stable data hook Task 9's click delegation targets), and
// ruling (the decided quote, honest about slate drift). DECIDED-ness and drift are THREAD-level
// facts (Task 2's `questionCardOf`) that a single block-list render cannot derive on its own --
// they arrive as an optional bag, kept optional so every existing call site
// (reply-render.test.ts) keeps compiling unchanged.

const question = (text: string): ReplyBlock => ({ text, marks: [], kind: "question" } as never);
const option = (text: string, recommended?: boolean): ReplyBlock =>
  ({ text, marks: [], kind: "option", ...(recommended ? { recommended: true } : {}) } as never);
const ruling = (text: string, ordinal: number): ReplyBlock =>
  ({ text, marks: [], kind: "ruling", ordinal } as never);

test("an un-ruled question turn: a paragraph for the question, one Choose-tappable row per option, ordinals in document order", () => {
  const html = blocksToHtml([question("Ship now, or wait?"), option("Ship now"), option("Wait", true)]);
  expect(html).toBe(
    `<p class="turn-body">Ship now, or wait?</p>` +
    `<div class="margin-option" data-margin-option="0">Ship now` +
      `<button type="button" class="margin-option-tap" data-margin-option-tap="0">Choose</button></div>` +
    `<div class="margin-option" data-margin-option="1">Wait` +
      `<span class="margin-option-recommended">Recommended</span>` +
      `<button type="button" class="margin-option-tap" data-margin-option-tap="1">Choose</button></div>`,
  );
});

test("decided (opts.decided) retires every Choose tap, but option rows and the recommended label stay", () => {
  const html = blocksToHtml(
    [question("Ship now, or wait?"), option("Ship now"), option("Wait", true)],
    { decided: true },
  );
  expect(html).not.toContain("margin-option-tap");
  expect(html).not.toContain("<button");
  expect(html).toContain(`<div class="margin-option" data-margin-option="0">Ship now</div>`);
  expect(html).toContain(
    `<div class="margin-option" data-margin-option="1">Wait<span class="margin-option-recommended">Recommended</span></div>`,
  );
});

test("a ruling renders the quoted text; no drift span when the bag doesn't say so", () => {
  const html = blocksToHtml([ruling("Wait", 1)]);
  expect(html).toBe(`<div class="margin-ruling">ruled: "Wait"</div>`);
});

test("a ruling shows the drift notice exactly when the bag says rulingQuoteMismatch", () => {
  const html = blocksToHtml([ruling("Wait", 1)], { rulingQuoteMismatch: true });
  expect(html).toBe(
    `<div class="margin-ruling">ruled: "Wait"</div>` +
      `<span class="margin-ruling-drift">the options have since changed</span>`,
  );
});

// Task 9 (margin-questions spec §4): the ruling mint (`zettel_rule`'s reply-grain arm, and the
// pane's own tap writer) carries an inline mention OBJECT purely to summon the asker -- it is
// not part of the testimony, and `questionCardOf`'s own `quote` (question-card.ts) never
// includes it either (it reads `block.text`, characters only). The two tests above never
// exercised this because their `ruling()` fixture carries no `objects` at all -- this is the
// FAST unit pin the slow browser gate (margin-question.e2e.ts) was standing in for alone.
test("a ruling's own mention object (the asker summon) never renders inline in the quote -- it is not part of the testimony", () => {
  const rulingWithMention: ReplyBlock =
    ({ text: "Wait a week", marks: [], kind: "ruling", ordinal: 1, objects: [{ offset: 0, seat: "cc/asker" }] } as never);
  const html = blocksToHtml([rulingWithMention]);
  expect(html).toBe(`<div class="margin-ruling">ruled: "Wait a week"</div>`);
  expect(html).not.toContain("mention");
  expect(html).not.toContain("cc/asker");
});

// SCOPE CHECK: the strip above must apply to `ruling` blocks only. An `option` block carrying
// the IDENTICAL objects shape (a real mention, not the asker-summon convention) must still
// render it -- otherwise the fix would silently swallow every genuine @mention in reply text.
test("the objects-strip is scoped to ruling blocks only -- an option carrying the same mention shape still renders it", () => {
  const optionWithMention: ReplyBlock =
    ({ text: "Ship now", marks: [], kind: "option", objects: [{ offset: 0, seat: "cc/asker" }] } as never);
  const html = blocksToHtml([optionWithMention]);
  expect(html).toContain(`<span class="mention"`);
  expect(html).toContain(`data-seat="cc/asker"`);
  expect(html).toContain("@cc/asker");
});

// SECURITY: this HTML is assigned straight to innerHTML by every pane call site (pane-view.tsx).
// A hostile peer's question/option/ruling text must render as inert text, never markup.
test("hostile question/option/ruling text is HTML-escaped throughout -- this is innerHTML", () => {
  const hostile = `<img src=x onerror=alert(1)>`;
  const html = blocksToHtml([question(hostile), option(hostile), option("safe", true)]);
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");

  const rulingHtml = blocksToHtml([ruling(hostile, 0)]);
  expect(rulingHtml).not.toContain("<img");
  expect(rulingHtml).toContain(`ruled: "&lt;img src=x onerror=alert(1)&gt;"`);
});
