// The conversation view: a passage as head, and the turns said about it. Spec §5, board 1PH-0
// (numbers) and 1VN-0 (the disc/name precedent, run spacing).
//
// Three dresses, one hue -- exactly `discKindFor` in ../topbar.ts, reused here at 20px instead
// of 22px (this file has its own gutter, so it re-derives the kind rather than importing the
// sidebar's disc-building code, which is sized for its own 22px chrome).
//
// A name prints once per speaker, on FIRST APPEARANCE -- not once per run. `Turn.showName`
// already encodes that (turns.ts); this file only obeys it.

import { blocksToHtml } from "@zettel/marginalia";
import { initialOf } from "../../../mention-menu.ts";
import { agentShaped } from "../../../attribution.ts";
import { shortTime } from "./times.ts";
import type { Turn } from "./turns.ts";

export interface ConversationModel {
  readonly context: { readonly before: string; readonly passage: string; readonly after: string };
  readonly turns: readonly Turn[];
  readonly self: string;
}

type DiscKind = "you" | "staff" | "person";

// Same rule as topbar.ts's `discKindFor`: you first, then whether the seat is namespaced.
const discKindFor = (author: string, self: string): DiscKind =>
  author === self ? "you" : agentShaped(author) ? "staff" : "person";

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
  return disc;
};

const buildTurn = (doc: Document, turn: Turn, self: string): HTMLElement => {
  const { reply } = turn;
  const article = doc.createElement("article");
  article.className = "zoom-turn";
  article.dataset["run"] = turn.startsRun ? "start" : "same";

  article.append(buildDisc(doc, reply.author, self));

  if (turn.showName) {
    const name = doc.createElement("span");
    name.className = "zoom-turn-name";
    name.textContent = reply.author;
    article.append(name);
  }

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
