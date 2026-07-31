import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { readThreads, type Thread } from "@zettel/marginalia";
import { classFor } from "./thread-class.ts";

// THE THREE STATES, one predicate each, all from `readThreads`.
//
// An ORPHAN is ZERO-WIDTH, not null: readThreads resolves a dead anchor to its collapse point
// (measured on the real record -- thread 379.anVsaWFu, {from:1125,to:1125}, anchorText ""), so
// the predicate is `to === from` and never `anchor === null`.
export interface ThreadView {
  readonly thread: Thread;
  readonly open: boolean;
  readonly orphaned: boolean;
  readonly resolved: boolean;
}

export const ORPHAN_SENTENCE = "the text this thread pointed at was deleted";

const viewOf = (t: Thread): ThreadView => {
  const orphaned = t.anchor === null || t.anchor.to === t.anchor.from;
  return { thread: t, orphaned, resolved: t.resolved, open: !t.resolved && !orphaned };
};

export const classify = (d: Doc): {
  open: ThreadView[];
  group: ThreadView[];
  counts: { resolved: number; orphaned: number };
} => {
  // `readThreads` already hides retracted threads by default; that default is the policy.
  const views = readThreads(d).map(viewOf);
  const group = views.filter((v) => !v.open);
  return {
    open: views.filter((v) => v.open),
    group,
    // PROPERTY counts, not a partition: a thread that is both resolved and orphaned is listed
    // ONCE (above) and counted TWICE (here). A partition with resolved winning would report
    // "0 orphaned" on a record that holds an orphan -- see threads.test.ts.
    counts: {
      resolved: group.filter((v) => v.resolved).length,
      orphaned: group.filter((v) => v.orphaned).length,
    },
  };
};

// "3 resolved · 1 orphaned" -- the published word (docs/discourse.md:220), never "detached".
export const groupLine = (counts: { resolved: number; orphaned: number }): string =>
  `${counts.resolved} resolved · ${counts.orphaned} orphaned`;

export const decorationsFor = (d: Doc): Decoration[] =>
  classify(d).open.flatMap((v) =>
    v.thread.anchor ? [{ from: v.thread.anchor.from, to: v.thread.anchor.to, className: classFor(v.thread.handle) }] : [],
  );
