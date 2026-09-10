// What a plain draft becomes, and whether this thread is waiting on this seat. Pure: no DOM, no
// record writes -- `composer.ts` owns both.

import type { Doc } from "@zettel/model";
import { parseMentions, type ReplyInputBlock } from "@zettel/marginalia";
import { replyBlocksAreEmpty, replyBlocksFromDoc } from "../../../reply-doc.ts";
import { unansweredFor } from "../../../../../zettel-cli/src/unanswered.ts";
import { displayFormOf } from "./view.ts";
import { shortTime } from "./times.ts";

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
 * `parseMentions` still runs LAST and still does the same job it did for the plain field: a typed
 * `@seat` token becomes a structural mention object, and the spans already sitting over that text
 * are remapped around it (`mentions.ts`'s `mapOffset`). The `@` menu completes a token as TEXT --
 * never as an object -- so this stays the single place a mention is minted, whether it was typed
 * out in full or picked from the menu.
 */
export const blocksFromDraft = (draft: Doc, seats: readonly string[]): readonly ReplyInputBlock[] =>
  parseMentions(replyBlocksFromDoc(draft), seats);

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
