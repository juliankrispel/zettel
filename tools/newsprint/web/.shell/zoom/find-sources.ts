// WHERE THE FOUR KINDS COME FROM, with no fetch of its own.
//
// Every source here is something the page already holds: the sidebar's record rows, the editor's
// own canonical DOM, the open record's threads, and the seats that have written in it. That is
// deliberate -- a finder that opened a new server door would be a second answer to "what is on
// this host", and the first one is already on screen behind the sheet.
//
// WHAT THIS CANNOT SEE, SAID OUT LOUD: passages and conversations in records OTHER than the one
// being read. They are not in this browser, and no door serves them -- `zettel find` searches one
// record, server-side, and nothing exposes it over HTTP. So the finder reaches every RECORD on the
// host and every PASSAGE of the one you are reading, and a cross-record passage search is a
// server-side row, not a silent partial result. The count line says "in N records" precisely so
// the reach is legible rather than assumed.

import { readThreads, seatsInDoc } from "@zettel/marginalia";
import type { Doc } from "@zettel/model";
import type { FindCandidate } from "./find-rank.ts";
import type { DocumentRow } from "./documents-view.ts";
import { discKindFor } from "./topbar.ts";

/** A block worth offering: prose with words in it, addressed by the handle the router uses. */
const PASSAGE_SELECTOR = "p[data-z], h1[data-z], h2[data-z], h3[data-z], li[data-z], blockquote[data-z]";

const flat = (text: string): string => text.replace(/\s+/gu, " ").trim();

export interface FindSources {
  /** The sidebar's rows, already in activity order. */
  readonly documents: readonly DocumentRow[];
  /** The record being read, or null before one opens. */
  readonly record: string | null;
  /** Its title as the sidebar knows it -- what a passage row prints as "where". */
  readonly title: string | null;
  /** The shelf names of records somebody has put away, as the arrangement reports them. */
  readonly archived?: ReadonlySet<string>;
  readonly doc: Doc | null;
  readonly editor: HTMLElement | null;
  readonly self: string;
}

export const findCandidates = (sources: FindSources): readonly FindCandidate[] => {
  const { record, title, doc, editor, self } = sources;
  const where = title ?? record ?? "";
  // THE ROOMS OF THIS APP, offered by name. Staff is the only one today, and it is here rather
  // than only in the sidebar's foot because a finder that can reach every passage of a record but
  // not the page listing the people who write in them is answering the smaller question.
  const away = sources.archived ?? new Set<string>();
  const out: FindCandidate[] = [
    { kind: "place", key: "staff", text: "Staff", where: "who works here", here: false },
    { kind: "act", key: "new-record", text: "New record", where: "make one and open it", here: false },
  ];
  out.push(...sources.documents.map((row, order) => ({
    kind: "record" as const,
    key: row.name,
    text: row.title,
    where: away.has(row.name) ? "archived" : row.current ? "the record you are reading" : "on this host",
    here: false,
    owed: row.owed,
    archived: away.has(row.name),
    order,
  })));

  if (editor !== null) {
    let order = 0;
    for (const block of editor.querySelectorAll<HTMLElement>(PASSAGE_SELECTOR)) {
      const handle = block.dataset["z"];
      const text = flat(block.textContent ?? "");
      // A block with no words addresses nothing a reader could recognise in a list.
      if (handle === undefined || text === "") continue;
      out.push({ kind: "passage", key: handle, text, where, record: record ?? "", here: true, order: order++ });
    }
  }

  if (doc !== null) {
    let order = 0;
    for (const thread of readThreads(doc)) {
      if (thread.resolved || thread.deleted) continue;
      const first = thread.replies.find((reply) => !reply.deleted);
      const text = flat(first?.text ?? thread.anchorText);
      if (text === "") continue;
      const last = thread.replies.filter((reply) => !reply.deleted).at(-1);
      out.push({
        kind: "conversation",
        key: thread.handle,
        text,
        where: last === undefined ? where : `${where} · ${last.author}`,
        record: record ?? "",
        here: true,
        order: order++,
      });
    }
    let seatOrder = 0;
    for (const seat of seatsInDoc(doc)) {
      if (discKindFor(seat, self) !== "staff") continue;
      out.push({ kind: "staff", key: seat, text: seat, where: `has written in ${where}`, record: record ?? "", here: true, order: seatOrder++ });
    }
  }
  return out;
};
