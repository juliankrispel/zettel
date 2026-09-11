import { parsePositionId, type Doc } from "@zettel/model";
import { readThreads, type Thread } from "./comments.js";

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

export const mentionsIn = (reply: { readonly text: string; readonly blocks: readonly { readonly objects?: readonly { readonly seat: string }[] }[] }, seat: string): boolean =>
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
  const threads = readThreads(doc);
  const answered = new Set(threads.flatMap(child => {
    const proposal = child.proposal;
    return !child.deleted && proposal !== undefined && proposal.status !== "open"
      && proposal.decidedBy === seat && proposal.conversation !== undefined
      ? [`${proposal.conversation.thread} ${proposal.conversation.reply}`] : [];
  }));
  for (const thread of threads) {
    if (thread.resolved || thread.deleted) continue;
    const replies = liveReplies(thread);
    const last = replies[replies.length - 1];
    if (last === undefined || last.author === seat) continue;
    // The proposal's opening turn is settled by its decision. Later replies still speak,
    // even from that same proposer; keep tombstoned boundaries in the identity comparison.
    if (thread.proposal !== undefined && thread.proposal.status !== "open"
      && last.author === parsePositionId(thread.handle).agent
      && last.handle === thread.replyBoundaries.keys().next().value) continue;
    // A decision answers precisely the attached turn, for the seat that decided it.
    // A later reply has another handle and is therefore owed again.
    if (mentionsIn(last, seat) && answered.has(`${thread.handle} ${last.handle}`)) continue;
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

