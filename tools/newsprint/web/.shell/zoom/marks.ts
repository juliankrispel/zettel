// Marks: where understanding has accumulated, and the door down into it.
//
// The decoration itself is not built here. `decorationsFor` already emits `zthread zthread-<handle>`
// spans for open threads, and document.css already dresses them -- 1px dotted at ink 40%, and
// --obligation 70% when `[data-margin-owed]` is set -- under a live-browser gate. This module
// supplies the two things that do NOT come free: the owed attribute, and the routing.

import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { handleFromClassList, selectorFor, THREAD_ACTIVE_CLASS, THREAD_CLASS } from "../../thread-class.ts";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import { levelForPassage, type ConversationLevel, type PassageLevel } from "./levels.ts";

/**
 * The `.zthread` span at `target`, or null. Split out of `anchorHandles` because the click path
 * now needs the ELEMENT (to measure it), not only its handles.
 */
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
 * The door's hit box, in px, measured back from the right edge of the mark's last line box: the
 * 4px gap plus the 6px ring `zoom.css`'s `#editor .zthread::after` draws there. ONE NUMBER, TWO
 * PLACES -- change it here and in that rule together, or the box and the paint drift apart and
 * the door becomes a strip of prose that navigates.
 */
export const DOOR_HIT = 10;

/**
 * Did this pointer land on the door rather than on the mark's own text?
 *
 * THE DOOR IS A PSEUDO-ELEMENT, so it is never an event target of its own: `event.target` is the
 * `.zthread` span whether the pointer hit a letter or the ring after it, and there is no DOM node
 * to ask. Geometry is the only channel left.
 *
 * THE LAST RECT, NOT THE BOUNDING ONE. A mark broken across lines has one client rect per line
 * fragment, and `::after` renders at the END of the content -- so it lives in the last fragment.
 * `getBoundingClientRect()` would union the fragments and put the "door" at the right edge of
 * whichever line happened to be widest, which on a wrapped mark is a strip of ordinary prose.
 */
export const doorHit = (
  rects: readonly { readonly top: number; readonly bottom: number; readonly right: number }[],
  x: number,
  y: number,
): boolean => {
  const last = rects[rects.length - 1];
  if (last === undefined) return false;
  return y >= last.top && y <= last.bottom && x > last.right - DOOR_HIT && x <= last.right;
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
 * Where a set of handles on one span goes.
 *
 * The handles are threads; the skip rule is about how many live conversations a passage carries,
 * so it is decided here from the record rather than from the DOM. A handle whose thread is gone
 * from the doc is dropped rather than followed into a level that cannot render.
 */
/**
 * Every thread this record still has an open conversation for.
 *
 * ONE READING PER PAINT, NOT ONE PER SPAN. `paintDoors` below asks this question about every mark
 * fragment on the page; `readThreads` walks the whole record, so calling it inside that loop would
 * make a paint cost O(fragments x history) -- the shape that made reading quadratic once already
 * (docs/superpowers/specs, "reading was quadratic in history"). It is derived once and passed in.
 */
/**
 * Every thread a door may point at: live, unresolved, and an actual conversation.
 *
 * A PROPOSAL IS NOT ONE, and this must agree with `conversationsOnPassage` (passage.ts) exactly.
 * Found 2026-09-09, by walking the live page: `passage.ts` had learned that a `zettel suggest`
 * thread is not a conversation, and this had not -- so on Insulin's Overview paragraph the door
 * counted three threads on the span, routed to Level 1 ("two or more"), and Level 1 then rendered
 * a list of ONE. It also addressed the passage with `1988.…`, a PROPOSAL's handle.
 *
 * That divergence is the one this file's own comment and passage.ts's header both warn about, and
 * the fix is not to filter in two places but to make this the single set both read. `paintDoors`
 * and `destinationFor` below share it, so a proposal now gets no door, is not counted toward
 * "two or more", and cannot be the address of a passage.
 */
const openThreads = (doc: Doc): ReadonlySet<string> => new Set(readThreads(doc)
  .filter((thread) => !thread.deleted && !thread.resolved && thread.proposal === undefined)
  .map((thread) => thread.handle));

/**
 * Mark the fragment that carries each passage's door, and unmark every other.
 *
 * WHY AN ATTRIBUTE AT ALL. The door is `zoom.css`'s `#editor .zthread[data-door]::after`, and
 * without the attribute that rule is `.zthread::after` -- which paints a ring on EVERY wrapper.
 * A mark is not one element: `packages/projection/src/segment.ts`'s `buildClassAt` merges every
 * covering decoration's classes per OFFSET, and `view-dom/render.ts` opens a fresh span each time
 * that merged string changes, so a whole-block mark with a narrower mark inside it arrives as
 * three spans and grew three rings -- two of them mid-sentence, where no passage ends. CSS cannot
 * say "the last element carrying this class", so the answer has to be written by script.
 *
 * WHAT A PASSAGE IS, FOR GROUPING: A THREAD'S OWN MARKED RANGE. Its door belongs at the end of
 * that range, which is the LAST fragment carrying that thread's class token -- so a fragment
 * paints a ring exactly when it is the last fragment of at least one thread it carries. Fragments
 * shared by several threads that all end there paint ONE ring, because a pseudo-element is one
 * ring however many threads chose it.
 *
 * THE REJECTED RULE, NAMED SO IT IS NOT RE-PROPOSED: grouping fragments by their THREAD-SET and
 * marking the last of each group. It is right on the nested shape and wrong on two OVERLAPPING
 * marks -- fragments {T1}, {T1,T2}, {T2} -- where the first fragment's set is unique, so it would
 * keep a ring in the middle of T1's own mark. marks.test.ts gates exactly that shape.
 *
 * NO CONVERSATION LOSES ITS DOOR. Every open thread's last fragment is marked, and that fragment
 * carries the thread's own class -- so `destinationFor` on it either opens that conversation or
 * opens the passage, and `conversationsOnPassage` (passage.ts) lists every thread sharing a span
 * with the passage handle, this one included.
 *
 * CLEAR-THEN-MARK over the whole host, exactly as `paintOwedAnchors` above and for the same
 * reason: wrappers are usually rebuilt on a reconcile, but view-dom's reference-skip fast path
 * leaves an unchanged block's spans alone, so a painter that only ADDED would leave a ring on a
 * fragment that has stopped being the end of anything.
 */
export const paintDoors = (editorHost: HTMLElement, doc: Doc): void => {
  for (const stale of editorHost.querySelectorAll<HTMLElement>("[data-door]")) {
    delete stale.dataset["door"];
  }
  for (const stale of editorHost.querySelectorAll<HTMLElement>("[data-conversation]")) {
    delete stale.dataset["conversation"];
  }
  const open = openThreads(doc);
  const lastFragment = new Map<string, HTMLElement>();
  // `querySelectorAll` answers in document order, which is what makes "last" mean "at the end of
  // the passage" rather than "whichever the walk happened to reach last".
  for (const fragment of editorHost.querySelectorAll<HTMLElement>(`.${THREAD_CLASS}`)) {
    for (const handle of anchorHandles(fragment)) {
      if (!open.has(handle)) continue;
      lastFragment.set(handle, fragment);
      // AND THE UNDERLINE, WHICH IS A SEPARATE QUESTION FROM THE DOOR (found by looking,
      // 2026-09-09). `document.css`'s `#editor .zthread` underlines any span carrying a thread
      // class, and an accepted `zettel suggest` proposal keeps its mark forever -- so Insulin's
      // Overview paragraph was dotted end to end, saying "a conversation lives here" for two
      // suggestions that are not conversations, while only "peptide hormone" actually was one.
      //
      // Marked per FRAGMENT, not per passage: a conversation underlines every fragment it covers,
      // where the door goes on the last alone. That is why this cannot reuse `data-door`.
      fragment.dataset["conversation"] = "";
    }
  }
  for (const fragment of lastFragment.values()) fragment.dataset["door"] = "";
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

export interface Marks { destroy(): void }

export interface MarksOptions {
  readonly editorHost: HTMLElement;
  readonly doc: () => Doc;
  readonly go: (level: PassageLevel | ConversationLevel) => void;
}

export const bindMarks = (opts: MarksOptions): Marks => {
  const { editorHost } = opts;
  const page = editorHost.ownerDocument;

  const open = (handles: readonly string[]): boolean => {
    const level = destinationFor(opts.doc(), handles);
    if (level === null) return false;
    opts.go(level);
    return true;
  };

  /*
   * A CLICK ON THE MARK'S TEXT IS LEFT ALONE, AND THAT IS THE POINT (passage-door design §2).
   *
   * This handler used to open the conversation for a click anywhere in the mark. Nothing here
   * prevented the caret -- view-dom's own click handler places one for ordinary prose, and
   * preventDefaults only for a <summary> or a task checkbox (mount.ts:3707-3731) -- but
   * `opts.go(...)` changed the level in the same tick and `main.ts`'s paint() hides `#editor`, so
   * the caret landed in an element that was hidden before the frame painted. Marked text was the
   * one place in the document a caret could not be seen.
   *
   * So there is nothing to ADD for the caret. There is something to STOP doing: only open when
   * the pointer actually landed on the door.
   *
   * The collapsed-selection guard stays: a click that ENDS a drag is a selection, not a door, and
   * without it selecting across a mark zooms into it as the pointer comes up.
   */
  const onClick = (event: MouseEvent): void => {
    if (page.defaultView?.getSelection()?.isCollapsed !== true) return;
    const anchor = anchorOf(event.target);
    if (anchor === null) return;
    // NO RING, NO DOOR. `paintDoors` decides which fragment of a mark carries the door; the hit
    // box has to agree, or the last ten pixels of a mid-sentence fragment stay a strip of
    // ordinary prose that navigates -- the same defect the paint fix removed, wearing its other
    // face, and invisible because nothing is drawn there to disagree with.
    if (!(anchor instanceof HTMLElement) || anchor.dataset["door"] === undefined) return;
    if (!doorHit([...anchor.getClientRects()], event.clientX, event.clientY)) return;
    open(anchorHandles(anchor));
  };

  // RULED 2026-09-08. A bare Enter is a paragraph split -- a mark's text is text first (design
  // §2), so it cannot also be navigation. Cmd/Ctrl+Enter keeps the door on the keyboard, from
  // exactly where the caret already is, which a pseudo-element door cannot offer: `::after` is
  // not focusable, not tabbable, and not activatable by a key.
  //
  // The modifier is FREE, verified rather than assumed: every other Enter binding on this surface
  // explicitly EXCLUDES meta and ctrl -- `margin.ts:901`, `conversation/composer.ts:106`, and this
  // handler's own previous form -- so nothing else claims it.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey
      || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    const selection = page.defaultView?.getSelection();
    if (selection?.isCollapsed !== true) return;
    if (open(anchorHandles(selection.anchorNode))) event.preventDefault();
  };

  editorHost.addEventListener("click", onClick);
  editorHost.addEventListener("keydown", onKeyDown, true);
  return {
    destroy: () => {
      editorHost.removeEventListener("click", onClick);
      editorHost.removeEventListener("keydown", onKeyDown, true);
    },
  };
};
