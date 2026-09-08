// The conversation view: a passage as head, and the turns said about it. Spec §5, board 1PH-0
// (numbers) and 1VN-0 (the disc/name precedent, run spacing).
//
// Three dresses, one hue -- `discKindFor` (../topbar.ts) is the one rule for that, shared here
// rather than re-derived: it's a pure (seat, self) -> kind function with no coupling to pixel
// size, and both surfaces already emit the identical `zoom-disc-${kind}` class. This file's
// discs render at 20px, the sidebar's at 22px, but that's a CSS fact, not a logic fact.
//
// The name prints on EVERY turn now (owner finding, 2026-09-08): gating the render on
// `Turn.showName` left a bare disc and a floating date on every continuation turn -- an empty row
// a real 29-reply thread showed six times over. `showName`/`turns.ts` still compute first-
// appearance correctly and stay -- it is still true information -- this file just no longer acts
// on it to hide the name.

import { blocksToHtml } from "@zettel/marginalia";
import { discKindFor } from "../topbar.ts";
import { shortTime } from "./times.ts";
import type { Turn } from "./turns.ts";

export interface ConversationModel {
  readonly context: { readonly before: string; readonly passage: string; readonly after: string };
  readonly turns: readonly Turn[];
  readonly self: string;
}

const buildHead = (doc: Document, context: ConversationModel["context"]): HTMLElement => {
  const head = doc.createElement("div");
  head.className = "zoom-convo-head";
  const before = doc.createElement("span");
  before.textContent = context.before;
  const passage = doc.createElement("mark");
  passage.className = "zoom-convo-passage";
  passage.textContent = context.passage;
  const after = doc.createElement("span");
  after.textContent = context.after;
  head.append(before, passage, after);
  return head;
};

// Spec §5 line 110: the display form is the seat's FIRST segment ("archivist"); the full seat is
// the title, which buildTurn sets below on `.zoom-turn-name` itself.
//
// This used to read the LAST segment, which is wrong: seats here are namespaced `<who>/<what>`
// (`advisor/claude`, `agent/session-7f3a`, `cc/zoom-conversation`). Last-segment renders
// `advisor/claude` and `julian/claude` as the same printed name, "claude" -- silently
// misattributing turns between two different participants. First-segment renders them "advisor"
// and "julian": distinct. Verified live: six consecutive turns by `advisor/claude` all printed
// "claude" under the old rule.
export const displayFormOf = (seat: string): string => seat.split("/")[0] ?? seat;

// `initialOf` (mention-menu.ts) derives an initial from the seat's LAST segment -- the opposite
// end from `displayFormOf` above. It is shared with the classic shell and the mention menu, and
// changing what it keys off is out of scope here and would ripple into both. Reusing it on this
// page would print a disc initial that disagrees with the name printed beside it (e.g. "C" next
// to "advisor"), which is worse than the one-liner duplicated below: this page derives its own
// initial from the SAME segment `displayFormOf` already picked, per spec §5.
const zoomInitialOf = (seat: string): string => (displayFormOf(seat)[0] ?? seat[0] ?? "?").toUpperCase();

const buildDisc = (doc: Document, author: string, self: string): HTMLElement => {
  const kind = discKindFor(author, self);
  const disc = doc.createElement("span");
  disc.className = `zoom-disc zoom-disc-${kind}`;
  disc.textContent = zoomInitialOf(author);
  // The seat is the disc's second level -- the initial alone names nobody.
  disc.title = author;
  // Same treatment as topbar.ts:118 -- a `title` on a `<span>` gives a screen reader nothing.
  disc.setAttribute("aria-label", kind === "you" ? `You, ${author}` : author);
  return disc;
};

const buildTurn = (doc: Document, turn: Turn, self: string): HTMLElement => {
  const { reply } = turn;
  const article = doc.createElement("article");
  article.className = "zoom-turn";
  article.dataset["run"] = turn.startsRun ? "start" : "same";

  article.append(buildDisc(doc, reply.author, self));

  // Printed on EVERY turn (owner finding, 2026-09-08), not gated on `turn.showName` any more --
  // see the file header. `showName` still exists and is still correct; this file just stopped
  // asking it.
  const name = doc.createElement("span");
  name.className = "zoom-turn-name";
  name.textContent = displayFormOf(reply.author);
  // The full seat is the title (spec §5) -- same second-level treatment as the disc just above.
  name.title = reply.author;
  article.append(name);

  const body = doc.createElement("div");
  body.className = "zoom-turn-body";
  if (reply.deleted) {
    body.textContent = "retracted";
  } else {
    // `blocksToHtml` returns HTML it has already escaped (text escaped, hrefs SAFE_URL-checked).
    // Assigning it to innerHTML is its intended use -- re-escaping or string-building around it
    // would double-escape marks and mention chips.
    body.innerHTML = blocksToHtml(reply.blocks, { selfSeat: self });
    // Spec §5: "One hue; the difference is shape, never a palette" -- the same law stated for
    // discs, and mentions are chips too. `chipHtml` (packages/marginalia/reply-render.ts) writes
    // a per-agent `style="color: ${agentColor(seat)}"` on every mention -- correct for the margin
    // pane, which wants colour-as-identity, but a violation of this page's one-hue law. Rather
    // than fork `chipHtml` (a shared package function other surfaces still want multi-hue from),
    // this page strips the inline colour it wrote so `.zoom-turn-body .mention`'s own CSS rule
    // (--identity, zoom.css) decides it instead.
    for (const chip of body.querySelectorAll<HTMLElement>(".mention")) chip.style.removeProperty("color");
  }
  article.append(body);

  // Spec §5: "A second turn in a run prints no time -- it is the turn's second level." The name
  // rule above prints on every turn regardless (2026-09-08 amendment); the run boundary still
  // governs the clock, which is why this is gated on `startsRun` and the name element above is
  // not.
  //
  // `|| dayLabel !== undefined` is a RULING (2026-09-08), not a reading: §5 states the run rule
  // and the day rule as separate bullets and never says which wins when one turn is both -- a
  // speaker's run carrying over midnight. Suppression is a redundancy saving, justified because a
  // continuation sits directly beneath its predecessor. A day rule destroys that redundancy: it
  // announces that time has passed, and a turn printed under "Monday 7 September" with no clock is
  // the one place on this page a reader most needs one. So the day boundary wins. Reverting this
  // is one clause if Julian rules otherwise.
  if (turn.startsRun || turn.dayLabel !== undefined) {
    const time = doc.createElement("span");
    time.className = "zoom-turn-time";
    time.textContent = shortTime(turn.time);
    article.append(time);
  }

  return article;
};

// Spec §5: "day rules (a hairline with 'Tuesday 2 September' / 'Today') between days." One
// per turn that carries a `dayLabel` (turns.ts computes which -- the first turn of each
// calendar day, including the very first turn overall), rendered immediately before it.
const buildDayRule = (doc: Document, label: string): HTMLElement => {
  const rule = doc.createElement("div");
  rule.className = "zoom-day-rule";
  rule.textContent = label;
  return rule;
};

export const renderConversation = (host: HTMLElement, model: ConversationModel): void => {
  const doc = host.ownerDocument;
  const head = buildHead(doc, model.context);
  const rule = doc.createElement("hr");
  rule.className = "zoom-convo-rule";
  const turns = model.turns.flatMap((turn) => {
    const built = buildTurn(doc, turn, model.self);
    return turn.dayLabel === undefined ? [built] : [buildDayRule(doc, turn.dayLabel), built];
  });
  host.replaceChildren(head, rule, ...turns);
};
