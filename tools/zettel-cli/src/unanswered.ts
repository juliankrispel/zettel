import { parsePositionId, type Doc } from "@zettel/model";
import { readThreads, type Thread } from "@zettel/marginalia";

// WHAT DO I STILL OWE? — the completeness question, which no stream can answer.
//
// `watch` says WHEN something arrived; `read --since` says WHAT CHANGED between two points.
// Neither answers "is there anything outstanding", and treating "no new wake" as "nothing
// outstanding" is how a burst of comments loses its tail: the doorbell rings once, the answerer
// goes to work, and the next two land while nothing is armed. Measured on this repo 2026-08-13 —
// three unanswered threads accumulated while every individual wake was handled correctly.
//
// This is derived from the record, so it does not care whether any process was running, whether a
// watcher restarted, or how many mentions shared one transaction. A zero here is a FACT, which is
// the only thing that makes it usable as a last check before going idle.

export interface OwedThread {
  readonly thread: string;
  readonly anchorText: string;
  /** What the thread is about -- prose, or the record itself. `anchorText` is "" for `record`. */
  readonly scope: "anchored" | "record";
  /** Who spoke last. */
  readonly lastAuthor: string;
  readonly lastReply: string;
  readonly lastText: string;
  /** True when that last reply @-mentions this seat, rather than merely being in a thread it joined. */
  readonly mentioned: boolean;
}

const liveReplies = (thread: Thread) => thread.replies.filter((reply) => !reply.deleted);

// A MENTION IS EITHER A STRUCTURED OBJECT OR PLAIN TEXT, and which one you get depends on
// whether the seat had written to the record yet: mention objects are only minted for seats the
// writer could know about, so the FIRST time a seat is summoned its mention is ordinary prose.
// Matching only objects therefore missed exactly the case where being told matters most -- a
// session arriving at a record it has never touched, asking what it owes.
const nameAfter = /[\w/-]/u;
const mentionedInText = (text: string, seat: string): boolean => {
  const token = `@${seat}`;
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    // `@agent/x` must not match a mention of `@agent/xyz`.
    const next = text[at + token.length];
    if (next === undefined || !nameAfter.test(next)) return true;
  }
  return false;
};

const mentionsIn = (reply: { readonly text: string; readonly blocks: readonly { readonly objects?: readonly { readonly seat: string }[] }[] }, seat: string): boolean =>
  reply.blocks.some((block) => (block.objects ?? []).some((object) => object.seat === seat)) ||
  mentionedInText(reply.text, seat);

const mentions = (thread: Thread, seat: string): boolean =>
  liveReplies(thread).some((reply) => mentionsIn(reply, seat));

/**
 * Threads this seat owes a reply to: unresolved, someone else spoke last, and the seat is
 * involved — it has replied in the thread, or it is mentioned somewhere in it.
 *
 * "Involved" is the load-bearing clause. Without it every thread in a busy document is owed by
 * everyone, the list stops being actionable, and a list nobody acts on is worse than none: it
 * teaches its reader to skip it.
 */
export const unansweredFor = (doc: Doc, seat: string): readonly OwedThread[] => {
  const out: OwedThread[] = [];
  for (const thread of readThreads(doc)) {
    if (thread.resolved || thread.deleted) continue;
    const replies = liveReplies(thread);
    const last = replies[replies.length - 1];
    if (last === undefined || last.author === seat) continue;
    // The proposal's opening turn is settled by its decision. Later replies still speak,
    // even from that same proposer; keep tombstoned boundaries in the identity comparison.
    if (thread.proposal !== undefined && thread.proposal.status !== "open"
      && last.author === parsePositionId(thread.handle).agent
      && last.handle === thread.replyBoundaries.keys().next().value) continue;
    const involved = replies.some((reply) => reply.author === seat) || mentions(thread, seat);
    if (!involved) continue;
    out.push({
      thread: thread.handle,
      anchorText: thread.anchorText,
      scope: thread.scope,
      lastAuthor: last.author,
      lastReply: last.handle,
      lastText: last.text,
      mentioned: mentionsIn(last, seat),
    });
  }
  return out;
};

const oneLine = (text: string, width = 100): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

export const renderUnanswered = (owed: readonly OwedThread[], seat: string): string => {
  // A DEFINITE ZERO. "nothing" as a bare empty output is indistinguishable from a command that
  // failed to run, which is the one thing this reading must never be mistaken for.
  if (owed.length === 0) return `nothing unanswered for ${seat}`;
  const lines = [`${owed.length} unanswered for ${seat} — someone else spoke last`];
  for (const row of owed) {
    lines.push("");
    lines.push(`thread=${row.thread}  ${row.lastAuthor}${row.mentioned ? "  @you" : ""}`);
    if (row.scope === "anchored" && row.anchorText.length > 0) lines.push(`  on: ${JSON.stringify(oneLine(row.anchorText, 60))}`);
    lines.push(`  ${oneLine(row.lastText)}`);
    lines.push(`  reply=${row.lastReply}`);
  }
  return lines.join("\n");
};
