// Marks: where understanding has accumulated, and the routing down into it.
//
// The decoration itself is not built here. `decorationsFor` already emits `zthread zthread-<handle>`
// spans for open threads. This module supplies the three things that do NOT come free: the owed
// attribute, the `data-conversation` attribute that tells a real conversation from an accepted
// `zettel suggest` proposal, and the routing a door follows.
//
// THE DOOR ITSELF IS NO LONGER HERE (passage-door design §3A, 2026-09-09). It was a 7px
// pseudo-element inside the line, so it had no DOM node of its own and its hit box had to be
// geometry -- `DOOR_HIT`, `doorHit`, and a click path that measured client rects. It is now a real
// floating element (`door.ts`), which is its own event target; all of that arithmetic went with
// it, and so did the `Cmd/Ctrl+Enter` binding, which existed only because a pseudo-element cannot
// hold focus.

import type { Doc } from "@zettel/model";
import { readThreads, type Thread } from "@zettel/marginalia";
import { handleFromClassList, selectorFor, THREAD_ACTIVE_CLASS, THREAD_CLASS } from "../../thread-class.ts";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import { levelForPassage, type ConversationLevel, type PassageLevel } from "./levels.ts";

/** The `.zthread` span at `target`, or null. */
const anchorOf = (target: EventTarget | null): Element | null => {
  const start = target instanceof Element ? target
    : target instanceof Node ? target.parentElement : null;
  return start?.closest(`.${THREAD_CLASS}`) ?? null;
};

/**
 * Every thread handle carried by the span at `target`.
 *
 * A SPAN CAN CARRY SEVERAL. Two conversations about overlapping prose share the characters where
 * they overlap, and that span gets a class token per thread -- so this returns a list, and the
 * caller decides between them. Reading only the first is how the second conversation on a passage
 * becomes unreachable.
 */
export const anchorHandles = (target: EventTarget | null): readonly string[] => {
  const anchor = anchorOf(target);
  if (anchor === null) return [];
  return [...new Set([...anchor.classList].flatMap((token) => {
    if (token === THREAD_ACTIVE_CLASS) return [];
    const handle = handleFromClassList([token]);
    return handle === null ? [] : [handle];
  }))];
};

/**
 * Mark every owed anchor so document.css can tint it.
 *
 * WRITTEN HERE BECAUSE NOTHING ELSE WILL. `[data-margin-owed]` is document.css's hook, but its
 * only writer is the margin's own paint (margin.ts:1128-1131) -- a module this page must not
 * import. Without this the owed tint simply never appears, silently and with no error, which is
 * why a gate asserts the attribute lands rather than asserting the colour.
 */
export const paintOwedAnchors = (editorHost: HTMLElement, doc: Doc, seat: string): void => {
  for (const stale of editorHost.querySelectorAll<HTMLElement>("[data-margin-owed]")) {
    delete stale.dataset["marginOwed"];
  }
  for (const row of unansweredFor(doc, seat)) {
    // Attribute-WORD matching, so a handle's `.` needs no CSS escaping (thread-class.ts:39).
    for (const anchor of editorHost.querySelectorAll<HTMLElement>(selectorFor(row.thread))) {
      anchor.dataset["marginOwed"] = "";
    }
  }
};

/**
 * Every thread a door may point at: live, unresolved, and an actual conversation.
 *
 * A PROPOSAL IS NOT ONE, and this must agree with `conversationsOnPassage` (passage.ts) exactly.
 * Found 2026-09-09, by walking the live page: `passage.ts` had learned that a `zettel suggest`
 * thread is not a conversation, and this had not -- so on Insulin's Overview paragraph the door
 * counted three threads on the span, routed to Level 1 ("two or more"), and Level 1 then rendered
 * a list of ONE. It also addressed the passage with `1988....`, a PROPOSAL's handle.
 *
 * The fix is not to filter in two places but to make this the single set every reader shares.
 * `paintConversations` and `destinationFor` below read it, and so does `door.ts` -- the door's
 * LABEL is derived from the same set as its DESTINATION, so a sheet cannot say "2 conversations"
 * and then land on one.
 *
 * ONE READING PER PAINT, NOT ONE PER SPAN. `paintConversations` asks this question about every
 * mark fragment on the page; `readThreads` walks the whole record, so calling it inside that loop
 * would make a paint cost O(fragments x history) -- the shape that made reading quadratic once
 * already (docs/superpowers/specs, "reading was quadratic in history"). It is derived once and
 * passed in.
 */
export const openConversationsOf = (doc: Doc): readonly Thread[] => readThreads(doc)
  .filter((thread) => !thread.deleted && !thread.resolved && thread.proposal === undefined);

const openThreads = (doc: Doc): ReadonlySet<string> =>
  new Set(openConversationsOf(doc).map((thread) => thread.handle));

/**
 * Mark every fragment a real conversation covers, and unmark every other.
 *
 * `data-conversation` IS WHAT `zoom.css` GROUNDS (passage-door design §3B). The mark is no longer
 * a dotted line; it is a wash of `--highlight`, and the wash must not fall on an accepted
 * `zettel suggest` proposal. `document.css`'s `#editor .zthread` dresses ANY span carrying a
 * thread class, and an accepted proposal keeps its mark forever -- so Insulin's Overview
 * paragraph read as one enormous conversation end to end, when the only conversation on it was
 * three words long.
 *
 * A MARK IS NOT ONE ELEMENT, which is why this is per FRAGMENT.
 * `packages/projection/src/segment.ts`'s `buildClassAt` merges every covering decoration's
 * classes per OFFSET, and `view-dom/render.ts` opens a fresh span each time that merged string
 * changes -- so a whole-block mark with a narrower mark inside it arrives as three spans, and a
 * conversation grounds all three.
 *
 * THE SISTER ATTRIBUTE `data-door` IS GONE (2026-09-09, §3A). It marked the LAST fragment of each
 * thread, because a ring painted by `::after` on every fragment put a dot mid-sentence where no
 * passage ends. The ring is retired, so the marker has no reader; the door is now one floating
 * element positioned against the passage's FIRST rect (`door.ts`), which is a question about
 * geometry rather than about which span is last.
 *
 * CLEAR-THEN-MARK over the whole host, exactly as `paintOwedAnchors` above and for the same
 * reason: wrappers are usually rebuilt on a reconcile, but view-dom's reference-skip fast path
 * leaves an unchanged block's spans alone, so a painter that only ADDED would leave a ground on a
 * fragment whose conversation has since been resolved.
 */
export const paintConversations = (editorHost: HTMLElement, doc: Doc): void => {
  for (const stale of editorHost.querySelectorAll<HTMLElement>("[data-conversation]")) {
    delete stale.dataset["conversation"];
  }
  const open = openThreads(doc);
  for (const fragment of editorHost.querySelectorAll<HTMLElement>(`.${THREAD_CLASS}`)) {
    for (const handle of anchorHandles(fragment)) {
      if (!open.has(handle)) continue;
      fragment.dataset["conversation"] = "";
    }
  }
};

export const destinationFor = (
  doc: Doc,
  handles: readonly string[],
): PassageLevel | ConversationLevel | null => {
  if (handles.length === 0) return null;
  const live = openThreads(doc);
  const open = handles.filter((handle) => live.has(handle));
  const first = handles[0];
  if (open.length === 0 || first === undefined) return null;
  // The passage is addressed by the first handle on the span: at Level 1 the page is "this
  // passage's conversations", and any of its threads names the same passage.
  return levelForPassage(first, open);
};
