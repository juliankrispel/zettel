/** @jsxImportSource preact */
// tools/newsprint/web/pane-chrome.tsx
//
// THE RIGHT PANE AS ONE TREE: the header, and whichever root is showing.
//
// WHAT THIS REPLACED, and why it is worth the move. The pane's contents were four independent
// Preact roots rendered into four hand-made hosts -- `#pane-stack-header-host`, `#pane-changes`,
// `#pane-comments`, `#pane-notifications` -- each mounted by its own `paint*` function in main.ts,
// and each needing to be UNMOUNTED by hand when the stack moved somewhere else. `setPaneStack`
// carried three `clear*` calls to do it, and the rule "clear the roots that are not showing" was
// something a person had to remember at every site that changed the stack.
//
// It was not remembered. Two defects in one slice came from exactly this seam:
//
//   * `paintComments` returned early at depth WITHOUT clearing, so the Threads list stayed mounted
//     under an open thread, took layout, and pushed the pinned reply composer 122px off the
//     bottom of the pane. Measured in real Chromium; invisible to every unit test.
//   * a root left mounted behind another is a screen-reader tree that disagrees with the screen,
//     which is the same fault wearing a different symptom.
//
// A tree cannot have that bug. What is not rendered is unmounted, by the renderer, on every
// paint -- so "only one root at a time" stops being a rule anyone can forget and becomes the
// shape of the thing.
//
// WHAT STAYS OUTSIDE, and must. `#pane-body` and `#pane-composer` are the THREAD's organs and are
// built imperatively on purpose: the composer owns an editor whose subtree must never be
// rebuilt, because a repaint landing mid-compose replaces the node holding a half-typed draft --
// observed for real on this project's other surface on 2026-07-26. They stay siblings of this
// tree rather than children of it, so Preact never reconciles them.
import { render } from "preact";
import {
  NotificationsRoot,
  type AttentionPanelHandlers,
  type AttentionPanelState,
} from "./attention-panel.tsx";
import { ChangesPane, type ChangesPaneHandlers, type ChangesPaneState } from "./changes-pane.tsx";
import {
  CommentsRoot,
  CommentsTabs,
  type CommentsRootHandlers,
  type CommentsRootState,
} from "./comments-root.tsx";
import { PaneStackHeader, rootOf, topOf, type PaneHeaderSlots, type PaneStackHandlers, type PaneStackState } from "./pane-stack.tsx";

/**
 * THE SHOWING ROOT AND ITS STATE, AS ONE VALUE.
 *
 * Three optional fields would have let a caller ask for the Changes root and hand over only the
 * Threads state -- a blank pane, silently, which is the failure mode this whole file exists to
 * make unconstructible. A tagged union cannot be half-supplied: naming the root IS supplying its
 * state.
 *
 * It is also what keeps the cost where it was. Building all three eagerly would run
 * `buildAttention` over the arrival log on every Changes repaint; the caller builds the one the
 * stack is showing, exactly as the three `paint*` functions each did behind their own early
 * return.
 */
export type PaneRootState =
  | { readonly kind: "changes"; readonly state: ChangesPaneState }
  | { readonly kind: "comments"; readonly state: CommentsRootState }
  | { readonly kind: "notifications"; readonly state: AttentionPanelState };

export interface PaneChromeState {
  readonly stack: PaneStackState;
  /** The root's state. Absent only when the stack is closed and there is no root to show. */
  readonly root?: PaneRootState;
  /** Controls the frame on top contributes to the header -- a thread's resolve, say. */
  readonly actions?: PaneHeaderSlots["actions"];
  readonly now?: number;
}

export interface PaneChromeHandlers {
  readonly stack: PaneStackHandlers;
  readonly changes: ChangesPaneHandlers;
  readonly comments: CommentsRootHandlers;
  readonly notifications: AttentionPanelHandlers;
}

const Chrome = ({ state, handlers }: {
  readonly state: PaneChromeState;
  readonly handlers: PaneChromeHandlers;
}) => {
  if (rootOf(state.stack) === null) return null;
  const top = topOf(state.stack);
  // A PUSHED FRAME COVERS THE ROOT IT CAME FROM. This was a CSS rule -- `#pane[data-frame=thread]
  // > #pane-comments { display: none }` -- because the root's host stayed mounted underneath. It
  // is a condition now: at depth the root is simply not rendered, so there is nothing to hide.
  const atRoot = top !== null && top.kind === "root";
  const root = atRoot ? state.root : undefined;
  return (
    <>
      <PaneStackHeader
        state={state.stack}
        handlers={handlers.stack}
        slots={{
          ...(state.actions === undefined ? {} : { actions: state.actions }),
          // The Threads root's tabs belong to the root, so they appear with it and not under a
          // thread pushed on top of it.
          ...(root?.kind === "comments"
            ? { tabs: <CommentsTabs state={root.state} onTab={handlers.comments.onTab} /> }
            : {}),
        }}
      />
      {root?.kind === "changes" && (
        <div id="pane-changes"><ChangesPane state={root.state} handlers={handlers.changes} /></div>
      )}
      {root?.kind === "comments" && (
        <div id="pane-comments"><CommentsRoot state={root.state} handlers={handlers.comments} /></div>
      )}
      {root?.kind === "notifications" && (
        <div id="pane-notifications">
          <NotificationsRoot state={root.state} handlers={handlers.notifications} now={state.now} />
        </div>
      )}
    </>
  );
};

/**
 * The tree's OWN host inside the pane, created once and reused.
 *
 * Still a host rather than `#pane` itself, and for the reason the hosts it replaced existed:
 * `render(vnode, parent)` claims a container's existing children as excess DOM the first time it
 * renders into one, and `#pane` holds the thread's organs. One host instead of four, though --
 * the four were four because four callers each needed their own, and there is one caller now.
 */
export const PANE_CHROME_HOST_ID = "pane-chrome";

const chromeHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(`:scope > #${PANE_CHROME_HOST_ID}`);
  const host = existing ?? paneEl.ownerDocument.createElement("div");
  if (existing === null) host.id = PANE_CHROME_HOST_ID;
  // FIRST, EVERY TIME, re-asserted rather than assumed: `pane.ts`'s `bodyHost` also prepends, so
  // whichever ran last used to win and the header rendered below the thread body.
  if (paneEl.firstElementChild !== host) paneEl.prepend(host);
  return host;
};

export const renderPaneChrome = (
  paneEl: HTMLElement,
  state: PaneChromeState,
  handlers: PaneChromeHandlers,
): void => {
  render(<Chrome state={state} handlers={handlers} />, chromeHost(paneEl));
};
