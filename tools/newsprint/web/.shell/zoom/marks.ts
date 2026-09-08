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
export const destinationFor = (
  doc: Doc,
  handles: readonly string[],
): PassageLevel | ConversationLevel | null => {
  if (handles.length === 0) return null;
  const live = new Set(readThreads(doc)
    .filter((thread) => !thread.deleted && !thread.resolved)
    .map((thread) => thread.handle));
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
