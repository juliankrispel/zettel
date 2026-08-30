// @vitest-environment jsdom
// tools/newsprint/web/pane-question-card.test.ts
//
// Task 8 (margin-questions spec §5): the pane renders a question turn as a card -- RENDER ONLY,
// no tap behaviour yet (Task 9 wires the click). This file proves the pane passes the fold's
// verdict (Task 2's `questionCardOf`) through to `blocksToHtml`'s new options bag: a decided
// card offers no Choose taps, and a decided ruling's drift notice appears exactly when the fold
// says the quote no longer matches the slate. Fixture pattern (Client + seatFixture + two-pane
// host, cardinality assertions) mirrors reply-branches-pane.test.ts (the direct neighbor for
// this exact rendering seam) rather than pane.test.ts's own plainer fixtures.
import { afterEach, test, expect } from "vitest";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import type { ReplyInputBlock } from "@zettel/marginalia";
import { classify } from "./threads.ts";
import { renderPane, type RenderPaneOpts } from "./pane.ts";

registerCommentIsland();

afterEach(() => { document.body.replaceChildren(); });

const PROSE = "Zettel is a rich text editing framework that is different, apparently, today.";

const seatFixture = (): Client => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  return new Client("julian", base);
};

const timeSeq = (start = 1_785_000_000_000): (() => number) => {
  let t = start;
  return () => t++;
};

const viewOf = (c: Client, handle: string) =>
  classify(c.doc).open.find((v) => v.thread.handle === handle)!;

const lastReplyHandle = (c: Client, handle: string): string =>
  viewOf(c, handle).thread.replies.at(-1)!.handle;

const q = (text: string): ReplyInputBlock => ({ kind: "question", text, spans: [] });
const opt = (text: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text, spans: [], ...(recommended ? { recommended: true } : {}) });
const ruling = (text: string, ordinal: number): ReplyInputBlock =>
  ({ kind: "ruling", text, spans: [], ordinal });

const noop: Pick<RenderPaneOpts, "onResolve" | "onReopen" | "onClose"> = {
  onResolve: () => {}, onReopen: () => {}, onClose: () => {},
};

const onePaneHost = (): { host: HTMLElement; pane: HTMLElement } => {
  const host = document.createElement("div");
  document.body.append(host);
  const pane = document.createElement("div");
  host.append(pane);
  return { host, pane };
};

test("an un-ruled question turn renders two Choose taps and the Recommended label", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(1, 7, "test", nextTime()).handle;
  c.replyBlocks(b, [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)], "test", nextTime());

  const { host, pane } = onePaneHost();
  renderPane({ view: viewOf(c, b), paneEl: pane, ...noop });

  expect(host.querySelectorAll("[data-margin-option-tap]")).toHaveLength(2);
  expect(host.querySelectorAll(".margin-option-recommended")).toHaveLength(1);
  expect(host.querySelectorAll(".margin-ruling")).toHaveLength(0);
});

test("once ruled, the card repaints decided: no tap buttons anywhere, and the ruling shows the quote with no drift", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(1, 7, "test", nextTime()).handle;
  c.replyBlocks(b, [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)], "test", nextTime());
  const qHandle = lastReplyHandle(c, b);
  c.replyBlocks(b, [ruling("Wait", 1)], "test", nextTime(), qHandle);

  const { host, pane } = onePaneHost();
  renderPane({ view: viewOf(c, b), paneEl: pane, ...noop });

  // Decided: the two option rows still render (their text is part of the record), but the
  // fold's `decided` retires every Choose tap -- host-wide, not just under the question turn.
  expect(host.querySelectorAll(".margin-option")).toHaveLength(2);
  expect(host.querySelectorAll("[data-margin-option-tap]")).toHaveLength(0);

  const rulingEl = host.querySelector(".margin-ruling")!;
  expect(rulingEl.textContent).toBe(`ruled: "Wait"`);
  expect(host.querySelectorAll(".margin-ruling-drift")).toHaveLength(0);
});

// The honesty case (spec §4): a ruling's own quoted text is what renders, always -- but when it
// no longer matches the current slate at its recorded ordinal, the pane must say so. The door
// does not cross-check a ruling's quote against the live slate at mint time (comments.ts's
// validateReplyBlocks has no such rule -- that check is the FOLD's, not the builder's), so a
// mismatched ruling is legally constructible through the same `replyBlocks` door used above:
// this is exactly what the crossed-writes law (spec §4, packages/collaboration's
// margin-question-crossed-writes.test.ts) produces on a second, concurrently-edited host.
test("a ruling whose quote no longer matches the slate at its ordinal draws the drift notice", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(1, 7, "test", nextTime()).handle;
  c.replyBlocks(b, [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)], "test", nextTime());
  const qHandle = lastReplyHandle(c, b);
  // Ordinal 1 names "Wait" in the current slate, but the ruling quotes something the slate at
  // ordinal 1 no longer says -- the drift the fold must render honestly, never re-resolved.
  c.replyBlocks(b, [ruling("Wait, actually let's ship", 1)], "test", nextTime(), qHandle);

  const { host, pane } = onePaneHost();
  renderPane({ view: viewOf(c, b), paneEl: pane, ...noop });

  expect(host.querySelectorAll("[data-margin-option-tap]")).toHaveLength(0);
  const rulingEl = host.querySelector(".margin-ruling")!;
  expect(rulingEl.textContent).toBe(`ruled: "Wait, actually let's ship"`);
  expect(host.querySelectorAll(".margin-ruling-drift")).toHaveLength(1);
});

// A LATER (non-deciding) ruling is dissent, not the decider (spec §4: "the earliest ruling ...
// wins the paint ... Later rulings render as ordinary branch replies, dissent stays visible, the
// card does not flicker"). It never gets the drift treatment -- it never won a paint to drift
// away from -- and the card's own `decided` state still comes from the FIRST ruling.
// Final review wave, Important #1: the Edit pencil throws uncaught on save for a ruling turn
// (comments.ts's "a ruling names its option by ordinal" refusal, because the round-trip in
// reply-doc.ts used to drop `ordinal`). The fix is to never offer the pencil on a ruling turn at
// all -- a ruling is a decision, not prose; dissent (a later ruling) is the correction mechanism,
// not an in-place edit (spec §4). An ordinary own turn is unaffected.
test("a ruling turn authored by the reading seat renders no edit affordance; an ordinary own turn still does", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(1, 7, "test", nextTime()).handle;
  c.replyBlocks(b, [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)], "julian", nextTime());
  const qHandle = lastReplyHandle(c, b);
  c.replyBlocks(b, [ruling("Wait", 1)], "julian", nextTime(), qHandle);

  const { host, pane } = onePaneHost();
  renderPane({ view: viewOf(c, b), paneEl: pane, agent: "julian", onReact: () => {}, ...noop });

  const questionTurn = host.querySelector<HTMLElement>(`[data-reply="${qHandle}"]`)!;
  const rulingHandle = viewOf(c, b).thread.replies.at(-1)!.handle;
  const rulingTurn = host.querySelector<HTMLElement>(`[data-reply="${rulingHandle}"]`)!;

  expect(questionTurn.querySelector("[aria-label='Edit reply']"), "an ordinary own turn still offers edit").not.toBe(null);
  expect(rulingTurn.querySelector("[aria-label='Edit reply']"), "a ruling is a decision, not prose").toBe(null);
  expect(rulingTurn.querySelector("[aria-label='Retract reply']"), "retract still applies to a ruling").not.toBe(null);
});

test("a second, later ruling on the same question is dissent: its own .margin-ruling draws no drift, and the card stays decided by the first", () => {
  const c = seatFixture();
  const nextTime = timeSeq();
  const b = c.comment(1, 7, "test", nextTime()).handle;
  c.replyBlocks(b, [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)], "test", nextTime());
  const qHandle = lastReplyHandle(c, b);
  c.replyBlocks(b, [ruling("Wait", 1)], "test", nextTime(), qHandle);
  c.replyBlocks(b, [ruling("Ship now", 0)], "test", nextTime(), qHandle);

  const { host, pane } = onePaneHost();
  renderPane({ view: viewOf(c, b), paneEl: pane, ...noop });

  expect(host.querySelectorAll(".margin-ruling")).toHaveLength(2);
  expect(host.querySelectorAll(".margin-ruling-drift")).toHaveLength(0);
  expect(host.querySelectorAll("[data-margin-option-tap]")).toHaveLength(0);
  const rulingTexts = [...host.querySelectorAll(".margin-ruling")].map((el) => el.textContent);
  expect(rulingTexts).toEqual([`ruled: "Wait"`, `ruled: "Ship now"`]);
});
