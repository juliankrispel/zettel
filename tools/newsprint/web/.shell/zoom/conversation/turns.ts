// Grouping. Spec §5: names print once on a speaker's FIRST APPEARANCE in the conversation, and
// consecutive turns by one speaker share a disc and a name. Those are two different rules, and
// board 1VN-0 shows why: `archivist` speaks twice, far apart, and the second turn carries a disc
// with no name. A "name once per run" reading would print it again.

import type { Reply } from "@zettel/marginalia";
import { dayKeyOf, dayLabelOf } from "./times.ts";

export interface Turn {
  readonly reply: Reply;
  readonly showName: boolean;
  readonly startsRun: boolean;
  readonly time: number | undefined;
  /**
   * Set on the first turn of a calendar day, including the very first turn overall -- spec §5's
   * day rule ("a hairline with 'Tuesday 2 September' / 'Today' between days"). `undefined` on
   * every other turn, so `view.ts` renders nothing for it.
   */
  readonly dayLabel: string | undefined;
}

export const turnsOf = (
  replies: readonly Reply[],
  timeOf: (handle: string) => number | undefined,
  now: number = Date.now(),
): readonly Turn[] => {
  const seen = new Set<string>();
  let previous: string | null = null;
  // A turn with no resolved time (times.ts's idKey-bridge trap, or a genuinely unclaimed
  // envelope) must neither draw a day rule of its own nor be mistaken for a day boundary by the
  // NEXT turn that does resolve -- so this only ever advances on a turn whose time is known.
  let lastDayKey: string | null = null;
  // BETWEEN DAYS MEANS BETWEEN (Julian, 2026-09-09). Spec §5: "day rules … BETWEEN days". A rule
  // before the FIRST turn is not between anything, and it stacked a second hairline directly under
  // the passage header's own -- two rules, three pixels apart, saying different things. The first
  // resolved turn now seeds the day without drawing one; the date it would have carried is still
  // there, in that turn's own "3d ago".
  //
  // Seeded rather than skipped-by-index, because index 0 may have no resolved time at all: if the
  // first turn's time is unknown and the second's is known, the second is still the first turn of a
  // day nobody has announced, and it must not draw a rule either.
  let seededDay = false;
  return replies.map((reply) => {
    const showName = !seen.has(reply.author);
    seen.add(reply.author);
    const startsRun = reply.author !== previous;
    previous = reply.author;
    const time = timeOf(reply.handle);
    let dayLabel: string | undefined;
    if (time !== undefined) {
      const dayKey = dayKeyOf(time);
      if (dayKey !== lastDayKey && seededDay) dayLabel = dayLabelOf(time, now);
      lastDayKey = dayKey;
      seededDay = true;
    }
    return { reply, showName, startsRun, time, dayLabel };
  });
};
