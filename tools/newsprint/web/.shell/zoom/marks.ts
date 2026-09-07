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
 * Every thread handle carried by the span at `target`.
 *
 * A SPAN CAN CARRY SEVERAL. Two conversations about overlapping prose share the characters where
 * they overlap, and that span gets a class token per thread -- so this returns a list, and the
 * caller decides between them. Reading only the first is how the second conversation on a passage
 * becomes unreachable.
 */
export const anchorHandles = (target: EventTarget | null): readonly string[] => {
  const start = target instanceof Element ? target
    : target instanceof Node ? target.parentElement : null;
  const anchor = start?.closest(`.${THREAD_CLASS}`) ?? null;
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

  // A click that ENDS a drag is a selection, not a door. Guarding on a collapsed selection is
  // what stops selecting across a mark from zooming into it as the pointer comes up.
  const onClick = (event: MouseEvent): void => {
    if (page.defaultView?.getSelection()?.isCollapsed !== true) return;
    open(anchorHandles(event.target));
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
      || event.isComposing || event.defaultPrevented) return;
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
