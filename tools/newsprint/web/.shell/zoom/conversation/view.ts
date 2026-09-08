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
import { initialOf } from "../../../mention-menu.ts";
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

const buildDisc = (doc: Document, author: string, self: string): HTMLElement => {
  const kind = discKindFor(author, self);
  const disc = doc.createElement("span");
  disc.className = `zoom-disc zoom-disc-${kind}`;
  disc.textContent = initialOf(author);
  // The seat is the disc's second level -- the initial alone names nobody.
  disc.title = author;
  // Same treatment as topbar.ts:118 -- a `title` on a `<span>` gives a screen reader nothing.
  disc.setAttribute("aria-label", kind === "you" ? `You, ${author}` : author);
  return disc;
};

// Spec §5: the display form is the seat's first segment (`archivist`); the full seat is the
// title, which buildTurn sets below on `.zoom-turn-name` itself. `initialOf` (mention-menu.ts)
// derives the same segment for the disc's initial -- this is its twin for the printed name, not a
// re-derivation of a different rule.
export const displayFormOf = (seat: string): string => seat.split("/").at(-1) ?? seat;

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
  }
  article.append(body);

  const time = doc.createElement("span");
  time.className = "zoom-turn-time";
  time.textContent = shortTime(turn.time);
  article.append(time);

  return article;
};

export const renderConversation = (host: HTMLElement, model: ConversationModel): void => {
  const doc = host.ownerDocument;
  const head = buildHead(doc, model.context);
  const rule = doc.createElement("hr");
  rule.className = "zoom-convo-rule";
  const turns = model.turns.map((turn) => buildTurn(doc, turn, model.self));
  host.replaceChildren(head, rule, ...turns);
};
