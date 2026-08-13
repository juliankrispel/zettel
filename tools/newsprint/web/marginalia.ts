// Preact owns the marginalia view. This Adapter retains only the editor-DOM integration:
// deriving threads, measuring anchors after commit, and decorating editor-owned anchor spans.
import type { Doc } from "@zettel/model";
import { h, render } from "preact";
import { MarginaliaView, type MarginaliaViewProps } from "./marginalia-view.tsx";
import { measureAnchors, placeCards } from "./rail.ts";
import { selectorFor, THREAD_ACTIVE_CLASS } from "./thread-class.ts";
import { classify, groupLine, type ThreadView } from "./threads.ts";

interface RailState {
  model?: Omit<MarginaliaViewProps, "unreadByThread" | "groupOpen">;
  unreadByThread: ReadonlyMap<string, number>;
}

const states = new WeakMap<HTMLElement, RailState>();

const groupSignature = (
  group: readonly ThreadView[],
  counts: { resolved: number; orphaned: number },
): string => JSON.stringify({
  line: groupLine(counts),
  entries: group.map((view) => ({
    handle: view.thread.handle,
    resolved: view.resolved,
    orphaned: view.orphaned,
    anchorText: view.orphaned ? "" : view.thread.anchorText,
    replies: view.thread.replies.map((reply) => ({
      handle: reply.handle,
      author: reply.author,
      deleted: reply.deleted,
      blocks: reply.blocks,
    })),
  })),
});

const paintView = (railEl: HTMLElement, state: RailState): void => {
  if (state.model === undefined) return;
  const groupOpen = railEl.querySelector<HTMLDetailsElement>("details.rail-group")?.open ?? false;
  render(h(MarginaliaView, {
    ...state.model,
    unreadByThread: state.unreadByThread,
    groupOpen,
  }), railEl);
};

/** Repaint reader-local unread state through the same Preact tree as the rail itself. */
export const renderThreadUnread = (
  railEl: HTMLElement,
  unreadByThread: ReadonlyMap<string, number>,
): void => {
  const state = states.get(railEl) ?? { unreadByThread: new Map<string, number>() };
  state.unreadByThread = new Map(unreadByThread);
  states.set(railEl, state);
  paintView(railEl, state);
};

const decorateActiveAnchor = (
  editorEl: HTMLElement,
  activeHandle: string | null,
): void => {
  for (const element of editorEl.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)) {
    element.classList.remove(THREAD_ACTIVE_CLASS);
  }
  if (activeHandle === null) return;
  for (const element of editorEl.querySelectorAll(selectorFor(activeHandle))) {
    element.classList.add(THREAD_ACTIVE_CLASS);
  }
};

export const renderMarginalia = (opts: {
  doc: Doc;
  railEl: HTMLElement;
  editorEl: HTMLElement;
  activeHandle: string | null;
  onOpen: (handle: string) => void;
}): void => {
  const { open, group, counts } = classify(opts.doc);
  const state = states.get(opts.railEl) ?? { unreadByThread: new Map<string, number>() };
  state.model = {
    open,
    group,
    counts,
    activeHandle: opts.activeHandle,
    onOpen: opts.onOpen,
    groupKey: groupSignature(group, counts),
  };
  states.set(opts.railEl, state);
  paintView(opts.railEl, state);

  // Measurement is deliberately outside Preact: these rects belong to the editor and viewport,
  // not to UI state. Preact's render is synchronous, so the card heights are ready here.
  const handles = open.map((view) => view.thread.handle);
  const boxes = measureAnchors(opts.editorEl, handles, window.scrollY);
  const heights = new Map(handles.map((handle) => [
    handle,
    opts.railEl.querySelector<HTMLElement>(`.rail-card[data-thread="${handle}"]`)?.offsetHeight ?? 0,
  ]));
  for (const placement of placeCards(boxes, handles, heights, opts.activeHandle, 8)) {
    const card = [...opts.railEl.querySelectorAll<HTMLElement>(".rail-card[data-thread]")]
      .find((candidate) => candidate.dataset["thread"] === placement.id);
    if (card === undefined) continue;
    card.style.position = "absolute";
    card.style.top = `${placement.y}px`;
  }
  for (const handle of handles) {
    if (boxes.has(handle)) continue;
    const card = [...opts.railEl.querySelectorAll<HTMLElement>(".rail-card[data-thread]")]
      .find((candidate) => candidate.dataset["thread"] === handle);
    if (card !== undefined) card.hidden = true;
  }

  decorateActiveAnchor(opts.editorEl, opts.activeHandle);
};
