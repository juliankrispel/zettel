// A passage, and the conversations on it. The derivation Level 1 renders and Level 2's header
// quotes -- and the reason both read the same source.
//
// THERE IS NO SUCH READING FUNCTION IN THE TREE, AND THAT IS NOT AN OVERSIGHT. `readThreads`
// returns a flat list; `threads.ts`'s `classify` groups by state (open/resolved/orphaned), not by
// passage; `marginalia`'s `layout.ts` is rail geometry. The record has no "passage" entity at all
// -- a passage is a range that several threads happen to point at.
//
// SO THE SPAN IS THE PASSAGE, and that is a deliberate choice. The door's own routing already
// reads its handle set off the span (marks.ts's `anchorHandles` -> `destinationFor` ->
// `levelForPassage`). If this file re-derived the set from the record by anchor overlap, the two
// could disagree -- a door that says "two or more, go to Level 1" landing on a list of one. Reading
// the same source makes that divergence unconstructible.
//
// Two threads on one passage really do share ONE span: `packages/projection/src/segment.ts`'s
// `buildClassAt` collects every covering decoration's classNames into a sorted Set, and
// `render.ts` opens one <span> per distinct merged class string.

import { materialize, type Doc } from "@zettel/model";
import { readThreads, type Thread } from "@zettel/marginalia";
import { selectorFor } from "../../thread-class.ts";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import { anchorHandles } from "./marks.ts";
import { crumbLabelOf, sentenceAround, type SentenceContext } from "./conversation/context.ts";

/**
 * Every live conversation on the passage `passage` addresses, in document order.
 *
 * `passage` is a THREAD handle used as a passage address -- `destinationFor` hands the first
 * handle on the span to `levelForPassage`, so a `#p/` hash always names one of the passage's own
 * threads (marks.ts's `destinationFor`). Its span is then what names the rest.
 */
export const conversationsOnPassage = (
  editorHost: HTMLElement,
  doc: Doc,
  passage: string,
): readonly Thread[] => {
  const onSpan = new Set<string>();
  for (const span of editorHost.querySelectorAll<HTMLElement>(selectorFor(passage))) {
    for (const handle of anchorHandles(span)) onSpan.add(handle);
  }
  // NO SPAN, NO SILENCE. A `#p/` link opened before the text has painted, or after the prose was
  // deleted, still has to render something honest: the thread the address names. An empty list
  // here would render a passage page saying there are no conversations on a passage that has at
  // least one, which is a lie the reader cannot check.
  if (onSpan.size === 0) onSpan.add(passage);
  return readThreads(doc)
    .filter((t) => !t.deleted && !t.resolved && onSpan.has(t.handle))
    // A SUGGESTED EDIT IS NOT A CONVERSATION (found by looking, 2026-09-09). `zettel suggest`
    // mints a thread carrying a `proposal`, and an accepted one stays on the record forever. Two
    // of those sat on Insulin's Overview paragraph, so Level 1 listed three "conversations", two
    // of which rendered as a bare `?` disc with no name, no line and no count -- `passageRowsOf`
    // reads the opening turn and a proposal has none.
    //
    // Filtering on SILENCE instead (`replies.length === 0`) was tried first and is wrong: a
    // thread minted by `buildComment` carries an empty doc, so a conversation somebody has opened
    // but not yet spoken in looks identical to a proposal, and five tests in this file say so.
    // Provenance is the honest discriminator -- a proposal is a different kind of object, with its
    // own accept/reject surface, not a quiet conversation.
    .filter((t) => t.proposal === undefined);
};

/**
 * The passage and the sentence around it.
 *
 * MOVED HERE FROM conversation/mount.ts, unchanged, so Level 1 and Level 2 cannot drift on what
 * "the passage" means. A record-scoped thread (spec §3.3) has no anchor to derive a sentence from
 * -- `anchorText` is "" for it unconditionally -- so before/after fall back to empty rather than
 * asking `sentenceAround` to make sense of a null range.
 */
/**
 * The block containing `offset`, as a half-open range into `materialize(doc)`.
 *
 * A BLOCK BOUNDARY IS A SPACE, WHICH IS WHY THIS IS NEEDED (found by looking, 2026-09-09).
 * `materialize` (model/doc.ts) renders every marker run as `" "` and every island as `"￼"`, so a
 * paragraph break arrives in the flattened string as an ordinary space -- indistinguishable from
 * the space between two words. `sentenceAround` stops at `.`, `!`, `?` and `\n`, none of which
 * appear, so a passage at the start of a paragraph walked backwards through the heading above it
 * and out the other side: Level 1 showed "Insulin Overview" as the dimmed lead-in to the Overview
 * paragraph, and "Regulation Secretion rises in response to..." as its tail. Clamping to the
 * block is the fix; the terminator set is fine as it is.
 */
export const blockBoundsAt = (doc: Doc, offset: number): { readonly start: number; readonly end: number } => {
  let at = 0;
  let start = 0;
  for (const run of doc.store.runs()) {
    if (run.deleted) continue;
    const width = run.kind === "text" ? run.text.length : 1;
    // A marker OPENS a block. One at or before the offset moves the floor to it; the first one
    // after the offset is the ceiling. The marker's own cell stays inside the block, which is
    // what keeps `sentenceAround`'s leading space (the boundary) rather than inventing a trim.
    if (run.kind === "marker") {
      if (at <= offset) start = at;
      else return { start, end: at };
    }
    at += width;
  }
  return { start, end: at };
};

export const contextOf = (thread: Thread, doc: Doc): SentenceContext => {
  if (thread.anchor === null) return { before: "", passage: thread.anchorText, after: "" };
  const full = materialize(doc);
  const { start, end } = blockBoundsAt(doc, thread.anchor.from);
  // Sliced rather than passed as bounds, so `sentenceAround` stays a pure function of one string
  // and cannot be handed a range it does not honour.
  return sentenceAround(full.slice(start, end), thread.anchor.from - start, thread.anchor.to - start);
};

/** One conversation, as Level 1 shows it: who opened it, what they said, how much followed. */
export interface PassageRow {
  readonly handle: string;
  /** The opening turn's author, or "" when nobody has spoken in this thread yet. */
  readonly author: string;
  /** The first LINE of the opening turn -- not its first paragraph, and not the whole of it. */
  readonly firstLine: string;
  /** Turns after the opening one (plan finding F6). */
  readonly replies: number;
  /**
   * The page's own owed fact: MEMBERSHIP of `unansweredFor(doc, self)`, exactly as
   * `paintOwedAnchors` (marks.ts) and `owedState` (page.ts) read it. NOT the composer's
   * `.mentioned`, which is narrower and is tied by spec §5 to that one label.
   */
  readonly owed: boolean;
}

/** A row's first line, capped. Long enough to be a sentence, short enough to be a row. */
const FIRST_LINE_CAP = 90;

export const passageRowsOf = (
  threads: readonly Thread[],
  doc: Doc,
  self: string,
): readonly PassageRow[] => {
  const owed = new Set(unansweredFor(doc, self).map((row) => row.thread));
  return threads.map((thread) => {
    // Retracted turns are not turns. `readThreads`'s default reading already drops them; the
    // explicit filter is belt-and-braces against that default ever changing underneath this file,
    // exactly as conversation/mount.ts says of its own.
    const live = thread.replies.filter((reply) => !reply.deleted);
    const opening = live[0];
    return {
      handle: thread.handle,
      author: opening?.author ?? "",
      // `crumbLabelOf` is a word-boundary cap that returns a short label byte-identical
      // (context.ts) -- the same function the crumb uses, reused rather than re-written.
      firstLine: crumbLabelOf((opening?.text ?? "").split("\n")[0] ?? "", FIRST_LINE_CAP),
      replies: Math.max(live.length - 1, 0),
      owed: owed.has(thread.handle),
    };
  });
};
