// What the record says about itself, derived once per paint: what is owed, and what has lost its
// passage. Both are pure functions of the Doc so they can be tested without a browser.

import type { Doc } from "@zettel/model";
import { readThreads, type Thread } from "@zettel/marginalia";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import type { OwedState } from "./topbar.ts";

/**
 * What waits on this seat.
 *
 * DELIBERATELY THIN, AND THAT IS THE POINT. `unansweredFor`'s definition of owed is about to
 * change -- cc/thread-exit's amendment makes it mention-only -- so this reads its length and its
 * first row and asserts nothing about WHY a thread is in the list. When the definition flips,
 * this function and its tests are already correct.
 */
export const owedState = (doc: Doc, seat: string): OwedState => {
  const owed = unansweredFor(doc, seat);
  return { count: owed.length, first: owed[0]?.thread ?? null };
};

/**
 * A conversation whose passage is gone.
 *
 * NOT A FIELD -- A ZERO-WIDTH ANCHOR. When the commented text is deleted the anchor collapses to
 * a point rather than disappearing, so "gone" is `from === to`. The `scope` test comes first and
 * is not optional: a record-scoped thread has `anchor === null` by construction and was never
 * about a passage, so it can never have lost one.
 *
 * A third copy of a predicate that is also private in margin.ts:192 and margin/view.tsx:76. When
 * Z5 retires the margin this becomes the only one.
 */
export const passageGone = (thread: Thread): boolean =>
  thread.scope === "anchored" && (thread.anchor === null || thread.anchor.from === thread.anchor.to);

/**
 * The foot's conversations, in document order.
 *
 * RESOLVED WINS THE TIEBREAK. A thread can be both resolved and gone, and the two readers in the
 * tree disagree about it: the margin subtracts resolved from the footer count, while threads.ts
 * counts resolved and orphaned as independent properties and lists such a thread once but counts
 * it twice. This follows the margin, because the foot is a door to unfinished business and a
 * resolved conversation is finished -- so a resolved-and-gone thread belongs in neither.
 *
 * The consequence is worth knowing before reading a count: on a record whose only orphan is also
 * resolved, this correctly returns none.
 */
export const goneThreads = (doc: Doc): readonly Thread[] =>
  readThreads(doc).filter((thread) => !thread.deleted && !thread.resolved && passageGone(thread));

/** "1 conversation whose passage is gone ›" — 1JP-0's wording, pluralised. */
export const footSentence = (count: number): string =>
  `${count} conversation${count === 1 ? "" : "s"} whose passage is gone ›`;

export interface Foot {
  render(doc: Doc): void;
  destroy(): void;
}

export const mountFoot = (host: HTMLElement, open: (thread: string) => void): Foot => {
  const doc = host.ownerDocument;
  let target: string | null = null;

  const door = doc.createElement("button");
  door.type = "button";
  door.className = "zoom-foot-door";
  const onClick = (): void => { if (target !== null) open(target); };
  door.addEventListener("click", onClick);

  return {
    render: (record) => {
      const gone = goneThreads(record);
      // ABSENT AT ZERO, not an empty rule: #zoom-foot:empty is display:none, so a page with
      // nothing lost has no line and no border under its last paragraph.
      if (gone.length === 0) {
        target = null;
        host.replaceChildren();
        return;
      }
      target = gone[0]?.handle ?? null;
      door.textContent = footSentence(gone.length);
      host.replaceChildren(door);
    },
    destroy: () => {
      door.removeEventListener("click", onClick);
      host.replaceChildren();
    },
  };
};
