// The Study pane's imperative Adapter. Preact owns every view below the two durable hosts;
// this module owns only those hosts because the composer and in-turn editor are opaque DOM
// implementations whose identity must survive ordinary chrome repaints.
import { h, render } from "preact";
import {
  PaneContextView,
  PaneRepliesView,
  TURN_EDIT_HOST_CLASS,
} from "./pane-view.tsx";
import type { OnReact } from "./reactions.ts";
import type { ThreadView } from "./threads.ts";

export interface RenderPaneOpts {
  readonly view: ThreadView | null;
  readonly paneEl: HTMLElement;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onClose: () => void;
  readonly agent?: string;
  readonly onReact?: OnReact;
  /**
   * Where the thread sits in the document, for the head of the pane. Passed in rather than derived
   * here because it comes from the editor's DOM, which this module does not hold -- and because a
   * pane that went looking for the editor would be a second reader of the outline's walk.
   */
  readonly section?: { readonly ordinal?: number; readonly title: string } | null;
  readonly editingHandle?: string | null;
  readonly onEdit?: (handle: string) => void;
  readonly onRetractReply?: (handle: string) => void;
  readonly onSaveEdit?: (handle: string) => void;
  readonly onCancelEdit?: () => void;
  readonly onTurnReplaced?: (handle: string) => void;
  /** A turn's own "Reply" control fired: the composer's next send should answer THIS handle. */
  readonly onReplyTarget?: (handle: string) => void;
  /**
   * The branch root a live working claim named (reply-branches slice, Task 10) -- the caller
   * (main.ts's `paintPane`) resolves this from `enrichedWorkingClaims`, the same derivation the
   * pane header's `agentWorkFor` already reads. `undefined`/`null` both mean "no row to place a
   * spinner on": either nothing is working in this thread, or the claim carried no branch at all
   * (an older CLI) and the header's own compat spinner speaks for it instead.
   */
  readonly workingBranch?: string | null;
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

// NOT `:scope > .turn` any more: a branch's turns (Task 9) nest one level inside
// `.branch[data-branch-root]`, so a direct-children-only query would miss every one of them --
// `existingHandles` would never see a branch turn as already-present, and it would replay the
// arrival transition on it every single repaint. Descendant reach costs nothing here: `.turn` is
// this component's own row class, painted nowhere else in the pane.
const replyNodes = (host: HTMLElement): ReadonlyMap<string, HTMLElement> => {
  const nodes = new Map<string, HTMLElement>();
  for (const node of host.querySelectorAll<HTMLElement>(".turn[data-reply]")) {
    const handle = node.dataset["reply"];
    if (handle !== undefined) nodes.set(handle, node);
  }
  return nodes;
};

export const renderPane = (opts: RenderPaneOpts): void => {
  const body = bodyHost(opts.paneEl);
  const context = contextHost(body);
  const replies = repliesHost(body);

  if (opts.view === null) {
    render(null, context);
    render(null, replies);
    delete replies.dataset["thread"];
    return;
  }

  const before = replyNodes(replies);
  const sameThread = replies.dataset["thread"] === opts.view.thread.handle;
  const existingHandles = new Set(before.keys());

  render(h(PaneContextView, {
    view: opts.view,
    section: opts.section ?? null,
    turns: opts.view.thread.replies.filter((reply) => !reply.deleted).length,
    viewer: opts.agent,
  }), context);
  render(h(PaneRepliesView, {
    thread: opts.view.thread,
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
