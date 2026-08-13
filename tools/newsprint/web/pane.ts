// The Study pane's imperative Adapter. Preact owns every view below the three durable hosts;
// this module owns only those hosts because the composer and in-turn editor are opaque DOM
// implementations whose identity must survive ordinary chrome repaints.
import { h, render } from "preact";
import type { AgentWorkView } from "./agent-work.ts";
import {
  PaneContextView,
  PaneRepliesView,
  PaneStickyView,
  TURN_EDIT_HOST_CLASS,
} from "./pane-view.tsx";
import type { OnReact } from "./reactions.ts";
import type { ThreadView } from "./threads.ts";

export interface RenderPaneOpts {
  readonly view: ThreadView | null;
  readonly paneEl: HTMLElement;
  readonly agentWork?: AgentWorkView | null;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onAgentWorkAction?: (seat: string) => void;
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onClose: () => void;
  readonly agent?: string;
  readonly onReact?: OnReact;
  readonly editingHandle?: string | null;
  readonly onEdit?: (handle: string) => void;
  readonly onRetractReply?: (handle: string) => void;
  readonly onSaveEdit?: (handle: string) => void;
  readonly onCancelEdit?: () => void;
  readonly onTurnReplaced?: (handle: string) => void;
}

export { TURN_EDIT_HOST_CLASS } from "./pane-view.tsx";

const bodyHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>("#pane-body");
  if (existing !== null) return existing;
  const body = document.createElement("div");
  body.id = "pane-body";
  paneEl.prepend(body);
  return body;
};

const stickyHeaderHost = (paneEl: HTMLElement, body: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(":scope > #pane-sticky-header");
  if (existing !== null) return existing;
  const sticky = document.createElement("div");
  sticky.id = "pane-sticky-header";
  paneEl.insertBefore(sticky, body);
  return sticky;
};

const contextHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-context");
  if (existing !== null) return existing;
  const context = document.createElement("div");
  context.className = "pane-context";
  body.prepend(context);
  return context;
};

const repliesHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-replies");
  if (existing !== null) return existing;
  const replies = document.createElement("div");
  replies.className = "pane-replies";
  body.append(replies);
  return replies;
};

const replyNodes = (host: HTMLElement): ReadonlyMap<string, HTMLElement> => {
  const nodes = new Map<string, HTMLElement>();
  for (const node of host.querySelectorAll<HTMLElement>(":scope > .turn[data-reply]")) {
    const handle = node.dataset["reply"];
    if (handle !== undefined) nodes.set(handle, node);
  }
  return nodes;
};

export const renderPane = (opts: RenderPaneOpts): void => {
  const body = bodyHost(opts.paneEl);
  const sticky = stickyHeaderHost(opts.paneEl, body);
  const context = contextHost(body);
  const replies = repliesHost(body);

  if (opts.view === null) {
    render(null, sticky);
    render(null, context);
    render(null, replies);
    delete replies.dataset["thread"];
    sticky.classList.remove("is-collapsed");
    return;
  }

  const before = replyNodes(replies);
  const sameThread = replies.dataset["thread"] === opts.view.thread.handle;
  const existingHandles = new Set(before.keys());

  render(h(PaneStickyView, {
    view: opts.view,
    paneEl: opts.paneEl,
    stickyEl: sticky,
    opts,
  }), sticky);
  render(h(PaneContextView, { view: opts.view, opts }), context);
  render(h(PaneRepliesView, {
    replies: opts.view.thread.replies,
    opts,
    existingHandles,
    animateNew: sameThread,
  }), replies);
  replies.dataset["thread"] = opts.view.thread.handle;

  const after = replyNodes(replies);
  for (const [handle, prior] of before) {
    const current = after.get(handle);
    if (current !== undefined && current !== prior) opts.onTurnReplaced?.(handle);
  }
};
