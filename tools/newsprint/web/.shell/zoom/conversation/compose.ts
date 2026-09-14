// What a plain draft becomes, and whether this thread is waiting on this seat. Pure: no DOM, no
// record writes -- `composer.ts` owns both.

import type { Doc } from "@zettel/model";
import { parseMentions, type ReplyInputBlock } from "@zettel/marginalia";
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
  mentionableFrom(parts.roster, parts.working, [...parts.authors, ...parts.granted], parts.self);

/**
 * WHAT SEND MAY LINK: the record-derived union, the same two halves a door would use. Kept as one
 * function so the menu can never offer a seat that send then refuses to link (the invariant
 * `mentions.ts`'s header states in so many words). Roster and working seats are deliberately NOT
 * here: presence is ephemeral and a door cannot see it, so linking against it would make the same
 * draft link on one reload and not the next.
 */
export const linkableSeats = (authors: readonly string[], granted: readonly string[]): readonly string[] =>
  [...new Set([...authors, ...granted])];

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
