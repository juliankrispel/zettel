// What a plain draft becomes, and whether this thread is waiting on this seat. Pure: no DOM, no
// record writes -- `composer.ts` owns both.

import type { Doc } from "@zettel/model";
import { parseMentions, type ReplyInputBlock } from "@zettel/marginalia";
import { unansweredFor } from "../../../../../zettel-cli/src/unanswered.ts";
import { displayFormOf } from "./view.ts";
import { shortTime } from "./times.ts";

/**
 * One textarea's worth of prose as reply blocks.
 *
 * NOT a reimplementation of `margin.ts`'s private `plainBlock` (`margin.ts:469`, and behind the
 * fence anyway). That function remaps `PickedMention` ranges -- offsets chosen through the rich
 * `@`-menu dropdown -- into structured `objects` before calling `parseMentions`. The remap exists
 * solely to serve the autocomplete dropdown. This composer has none, so `parseMentions`'s own
 * typed-token detection (`mentions.ts`'s `editsFor`, longest literal seat prefix) is the entire
 * mechanism a plain field needs.
 */
export const blocksFromText = (raw: string, seats: readonly string[]): readonly ReplyInputBlock[] => {
  const text = raw.trim();
  return parseMentions([{ kind: "paragraph", text, spans: [] }], seats);
};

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
