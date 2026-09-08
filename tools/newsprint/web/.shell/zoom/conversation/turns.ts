// Grouping. Spec §5: names print once on a speaker's FIRST APPEARANCE in the conversation, and
// consecutive turns by one speaker share a disc and a name. Those are two different rules, and
// board 1VN-0 shows why: `archivist` speaks twice, far apart, and the second turn carries a disc
// with no name. A "name once per run" reading would print it again.

import type { Reply } from "@zettel/marginalia";

export interface Turn {
  readonly reply: Reply;
  readonly showName: boolean;
  readonly startsRun: boolean;
  readonly time: number | undefined;
}

export const turnsOf = (
  replies: readonly Reply[],
  timeOf: (handle: string) => number | undefined,
): readonly Turn[] => {
  const seen = new Set<string>();
  let previous: string | null = null;
  return replies.map((reply) => {
    const showName = !seen.has(reply.author);
    seen.add(reply.author);
    const startsRun = reply.author !== previous;
    previous = reply.author;
    return { reply, showName, startsRun, time: timeOf(reply.handle) };
  });
};
