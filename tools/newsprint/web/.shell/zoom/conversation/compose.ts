// What a plain draft becomes, and whether this thread is waiting on this seat. Pure: no DOM, no
// record writes -- `composer.ts` owns both.

import { parsePositionId, type Doc } from "@zettel/model";
import { mentionableSeats, mentionsIn, parseMentions, readThreads, unlinkedMentions, type ReplyInputBlock } from "@zettel/marginalia";
import { replyBlocksAreEmpty, replyBlocksFromDoc } from "../../../reply-doc.ts";
import { unansweredFor } from "../../../../../zettel-cli/src/unanswered.ts";
import { displayFormOf } from "./view.ts";
import { shortTime } from "./times.ts";
import { mentionableFrom, type MentionableSeat } from "../../../mention-menu.ts";

/**
 * One draft editor's worth of prose as reply blocks -- WITH ITS MARKS.
 *
 * WHAT REPLACED `blocksFromText`, AND WHY IT HAD TO. Until board 2B8-0 this composer's draft was a
 * `<textarea>`, so a draft was a `string` and a block was `{ text, spans: [] }` -- an empty span
 * list, always, because a plain field has nowhere to put a mark. Bold, italic and a link are not
 * decorations on that string: `ReplyMarkSpan` is what `buildReplyRich` reads (`comments.ts:610`,
 * one `addMark` per span), so a composer that cannot produce spans cannot produce a bold word in
 * the record no matter what it draws on screen. Asterisks in the text would be asterisks in the
 * record.
 *
 * `replyBlocksFromDoc` is the extraction, and it is REUSED rather than rewritten. It reads a local
 * draft Doc through the projection and returns text, coalesced spans and mention objects -- the
 * exact `ReplyInputBlock` shape the builder takes. Copying it here would fork the one piece of
 * arithmetic that decides what a mark's offsets mean, in a repo where the mark vocabulary is the
 * thing most easily got subtly wrong.
 *
 * `parseMentions` runs last, retaining existing draft mention objects and recognizing any
 * typed tokens not yet completed. Both paths keep the full seat in the structural object.
 */
export const blocksFromDraft = (draft: Doc, seats: readonly string[]): readonly ReplyInputBlock[] =>
  parseMentions(replyBlocksFromDoc(draft), seats);

/**
 * WHO THE `@` MENU MAY OFFER: written ∪ granted ∪ roster ∪ working, minus self.
 *
 * THE GRANTED HALF WAS MISSING HERE UNTIL 2026-09-14. The doors were widened on 2026-09-13 to link
 * an `@token` against written ∪ granted ∪ roster (`mentionableSeats`, row 141), but this page's menu
 * kept offering only the three ephemeral-or-written halves -- so a seat Julian had just GRANTED in
 * "Guru Board" was unofferable until it spoke, and a hand-typed `@cc/perf` landed as prose that
 * woke nobody. A grant is the record's own statement that a seat may write here; a seat that may
 * write is a seat you may address. Granted-but-absent seats read like any other absent seat: the
 * `present` flag still means "connected right now" and nothing else.
 */
export const mentionVocabulary = (parts: {
  readonly roster: readonly string[];
  readonly working: readonly string[];
  readonly authors: readonly string[];
  readonly granted: readonly string[];
  readonly self: string;
}): readonly MentionableSeat[] =>
  mentionableFrom(parts.roster, parts.working, parts.authors, parts.self, parts.granted);

/**
 * WHAT SEND MAY LINK: the same four halves as the door and menu, through marginalia's one union.
 */
export const linkableSeats = (
  authors: readonly string[], granted: readonly string[], roster: readonly string[] = [], working: readonly string[] = [],
): readonly string[] => mentionableSeats(authors, granted, roster, working);

/**
 * A seat this host has MET -- introduced through `zettel_introduce`, with the one line it gave.
 *
 * `source` HAS ONE MEMBER SINCE BOARD ROW 180 (2026-09-28). It carried `"hired"` too, for a seat
 * the person had configured a runner for; there are no runners, so nothing can produce that value
 * and the pages that printed a different sentence for it printed one nobody could reach.
 */
export interface KnownSeat {
  readonly seat: string;
  readonly purpose: string;
  readonly source?: "introduced";
}

/**
 * ROW 139: THE `@` MENU'S LAST ROW. A seat the host knows but this record has not granted is
 * offered as "grant and mention" -- never arbitrary text, because a mention spawns a process with
 * a person's files in scope and a text-matched summons would let anyone who can type into a record
 * start one. Rows the vocabulary already holds (written, granted, connected, working) are not
 * repeated, and self is never offered anything.
 */
export const grantOffers = (
  known: readonly KnownSeat[],
  vocabulary: readonly MentionableSeat[],
  self: string,
): readonly MentionableSeat[] => {
  const offered = new Set(vocabulary.map((entry) => entry.seat));
  return known
    .filter((entry) => entry.seat !== self && !offered.has(entry.seat))
    .map((entry) => ({ seat: entry.seat, present: false, grant: entry.purpose }));
};

/**
 * THE REFUSAL HALF (row 139's amendment): a known seat typed raw -- the row dismissed, the name
 * left as characters -- must not land as prose that wakes nobody. `unlinkedMentions` is the
 * doors' own check for exactly this and is reused, asked only about seats the host knows that
 * this record cannot link and that no grant is pending for. `@nobody` is ordinary prose.
 */
export const unlinkedKnownSeats = (
  text: string,
  known: readonly string[],
  linkable: readonly string[],
  pending: readonly string[],
): readonly string[] => {
  const excluded = new Set([...linkable, ...pending]);
  return unlinkedMentions(text, known.filter((seat) => !excluded.has(seat)), []);
};

export const unlinkedKnownRefusal = (seats: readonly string[]): string =>
  `${seats.join(", ")} ${seats.length === 1 ? "is" : "are"} known here but ${seats.length === 1 ? "holds" : "hold"} ` +
  'no grant in this record — pick "grant and mention" from the @ menu, or leave the name out.';

/**
 * Is there anything here to send?
 *
 * NOT `text.trim() === ""` over the joined blocks, which is what the textarea's own guard was and
 * what a reader reaches for first. A draft holding one mention and no prose (`@nik`) has EMPTY
 * text after `parseMentions` lifts the token out into an object -- so a text-only emptiness test
 * silently refuses to send it. `replyBlocksAreEmpty` checks both halves, which is why it exists.
 */
export const draftIsEmpty = (blocks: readonly ReplyInputBlock[]): boolean => replyBlocksAreEmpty(blocks);

export interface ComposerOwed {
  readonly reason: string;
}

/**
 * Does the open thread wait on this seat, and why?
 *
 * Reads exactly one field of `OwedThread` (`unanswered.ts:16-27`): `.mentioned`, which is computed
 * against the thread's LAST live reply alone. Spec §5 says the label shows "only when the last
 * turn names you" -- that is `.mentioned`, verbatim, never `unansweredFor`'s broader `involved`
 * gate (a reply in the thread OR a mention anywhere in it), which decides list membership for the
 * topbar's owed count, not this label. `page.ts:12-15` notes `involved` is about to change
 * (cc/thread-exit's mention-only amendment); this is already insulated, because it never reads
 * `involved` at all.
 */
export const composerOwed = (
  doc: Doc,
  self: string,
  handle: string,
  timeOf: (replyHandle: string) => number | undefined,
  now: number = Date.now(),
): ComposerOwed | null => {
  const row = unansweredFor(doc, self).find((r) => r.thread === handle);
  if (row === undefined || !row.mentioned) return null;
  return { reason: `${displayFormOf(row.lastAuthor)} named you ${shortTime(timeOf(row.lastReply), now)}` };
};

/**
 * Who may finish a conversation: the record's founder, the seat that opened it, and any seat the
 * last turn named. This lived in `foot.ts` until the act moved into the composer's send menu
 * (2026-09-21). One rule, one copy: both surfaces ask it rather than agreeing with each other.
 */
export const canResolve = (doc: Doc, handle: string, self: string, founder?: string): boolean => {
  const thread = readThreads(doc).find((entry) => entry.handle === handle);
  if (thread === undefined || thread.resolved || thread.deleted) return false;
  const last = thread.replies.filter((reply) => !reply.deleted).at(-1);
  return self === founder || parsePositionId(handle).agent === self || (last !== undefined && mentionsIn(last, self));
};
