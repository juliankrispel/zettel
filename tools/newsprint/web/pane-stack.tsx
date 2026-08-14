/** @jsxImportSource preact */
// tools/newsprint/web/pane-stack.tsx
//
// THE RIGHT PANE IS ONE NAVIGATION STACK WITH THREE ROOTS.
//
// This is the structural idea the three-pane chrome follows from, and the thing it rules out is
// where it earns its keep: three panels each inventing their own navigation. Under that shape,
// "a comment in the Comments list opens that thread" and "a block clicked in the document scopes
// the Changes list" are two features, with two headers, two close controls, and two answers to
// what going back means. Under this one they are the SAME GESTURE and the header is written once.
//
// If you find yourself writing per-root header logic, stop. `pane-stack.test.ts` asserts that the
// three roots produce a byte-identical header shape, which is that instruction as a gate rather
// than as a comment.
//
// DEPTH IS OPENNESS, and there is no second representation of it. An `open: boolean` beside the
// frames would be two facts about one thing, and they drift: the pane becomes able to be open
// with nothing in it, or shut with a stack still standing behind it. Closed is the empty stack.
//
// WHAT THIS MODULE DOES NOT KNOW: what any root renders. It owns the stack, the header, and
// nothing else -- the roots are painted into `#pane-stack-body` by their own modules, exactly as
// the Margin and the Changes ledger already paint into hosts of their own.
import { render, type ComponentChildren } from "preact";
import { shortcutFor, shortcutTooltip } from "./shortcuts.ts";

/** The three surfaces the right pane can be showing. Nothing else is a pane. */
export type PaneRoot = "changes" | "comments" | "notifications";

/**
 * One frame.
 *
 * Every frame carries its `root`, including the pushed ones. That is what lets the header say
 * *Back to Comments* rather than *Back*, and what keeps a thread pushed from the Comments list
 * and a thread pushed from a Notifications row distinguishable to the thing that has to draw the
 * way out of them.
 */
export type PaneFrame =
  | { readonly kind: "root"; readonly root: PaneRoot }
  | { readonly kind: "thread"; readonly root: PaneRoot; readonly handle: string }
  | { readonly kind: "block"; readonly root: PaneRoot; readonly handle: string; readonly label: string };

export interface PaneStackState {
  /** Bottom first. Empty is closed, and empty is the ONLY closed. */
  readonly frames: readonly PaneFrame[];
}

export const CLOSED: PaneStackState = { frames: [] };

const ROOT_TITLE: Record<PaneRoot, string> = {
  changes: "Changes",
  comments: "Threads",
  notifications: "Notifications",
};

export const topOf = (state: PaneStackState): PaneFrame | null =>
  state.frames.at(-1) ?? null;

/** Which root the stack is standing in, at any depth. */
export const rootOf = (state: PaneStackState): PaneRoot | null =>
  state.frames[0]?.root ?? null;

export const titleOf = (state: PaneStackState): string | null => {
  const top = topOf(state);
  if (top === null) return null;
  if (top.kind === "root") return ROOT_TITLE[top.root];
  // A thread's handle is an address, not a name. "Thread" is what a reader can act on; the
  // thread's own words are in the frame below the header, where there is room for them.
  return top.kind === "thread" ? "Thread" : top.label;
};

const sameFrame = (a: PaneFrame, b: PaneFrame): boolean =>
  a.kind === b.kind && a.root === b.root
  && (a.kind === "root" || b.kind === "root" || a.handle === b.handle);

/**
 * Show a root. THE STACK IS REPLACED, not pushed onto -- only one root is ever open.
 *
 * Pressing the button for the root you are already AT closes the pane, because a masthead button
 * that is lit means "showing", and pressing it again means "done". Pressing it from a DEPTH is a
 * different sentence: it means "back to the list", and closing there would throw away the
 * reader's place in answer to a gesture that reads like a step rather than an exit.
 */
export const openRoot = (state: PaneStackState, root: PaneRoot): PaneStackState => {
  if (rootOf(state) === root) {
    return state.frames.length === 1 ? CLOSED : { frames: [{ kind: "root", root }] };
  }
  return { frames: [{ kind: "root", root }] };
};

/**
 * Show a root, IDEMPOTENTLY -- never a toggle.
 *
 * `openRoot` is what a masthead BUTTON does, and a button that is already lit must close when
 * pressed again. A programmatic open is a different sentence: "the pane is now showing Changes,
 * scoped to this block" is what a lane-mark click means, and routing that through the toggle made
 * it CLOSE the pane whenever it happened to already be open -- a re-scope that dismissed the
 * thing it was re-scoping. Two verbs, because there are two meanings.
 */
export const showRoot = (state: PaneStackState, root: PaneRoot): PaneStackState =>
  rootOf(state) === root && state.frames.length === 1
    ? state
    : { frames: [{ kind: "root", root }] };

/** Go deeper. Pushing the frame already on top is a no-op, not a second copy of it. */
export const push = (state: PaneStackState, frame: PaneFrame): PaneStackState => {
  if (state.frames.length === 0) return { frames: [{ kind: "root", root: frame.root }, frame] };
  const top = topOf(state);
  if (top !== null && sameFrame(top, frame)) return state;
  return { frames: [...state.frames, frame] };
};

/**
 * Go back one.
 *
 * Popping the root is a NO-OP rather than a close. A pane at depth 0 draws no `back` control, so
 * this should be unreachable -- and an unreachable path that silently dismisses the pane is how a
 * stray keystroke or a repaint becomes an unexplained disappearance.
 */
export const pop = (state: PaneStackState): PaneStackState =>
  state.frames.length <= 1 ? state : { frames: state.frames.slice(0, -1) };

/** Dismiss, from any depth. The next open starts at its root. */
export const close = (): PaneStackState => CLOSED;

export interface PaneStackHandlers {
  readonly onBack: () => void;
  readonly onClose: () => void;
}

/**
 * What the frame on top contributes to the ONE header.
 *
 * THE HEADER IS STILL WRITTEN ONCE. `back`, the title and `close` are this module's, identical
 * for every root at every depth -- that is the structural idea, and `pane-stack.test.ts` still
 * asserts the three roots produce an identical chrome. What a frame may add is CONTENT, handed in
 * rather than drawn by a header of its own:
 *
 *   actions   controls that belong to the thing on screen -- go-to-anchor and resolve for a
 *             thread, nothing for a list.
 *   tabs      a second row: the Threads root's open/resolved split.
 *
 * WHY SLOTS RATHER THAN A SECOND HEADER, which is what this replaced: the thread frame drew its
 * own `.pane-header` with its own title and its own close, so a reader looking at a thread saw
 * two titles and two closes, and the stack's header ended up BELOW the thread body because
 * `pane.ts` prepends its own hosts. Two headers is the failure the one-stack design exists to
 * prevent, and it had grown back inside the pane while the gate watched the three roots.
 */
export interface PaneHeaderSlots {
  readonly actions?: ComponentChildren;
  readonly tabs?: ComponentChildren;
}

const Header = ({ state, handlers, slots }: {
  readonly state: PaneStackState;
  readonly handlers: PaneStackHandlers;
  readonly slots: PaneHeaderSlots;
}) => {
  const title = titleOf(state);
  if (title === null) return null;
  const below = state.frames.at(-2);
  return (
    <div id="pane-stack-header" data-root={rootOf(state) ?? undefined} data-depth={state.frames.length}>
      <div className="pane-stack-bar">
        {below !== undefined && (
          <button
            type="button"
            className="pane-stack-back"
          // NAMED, not an arrow with no destination. `Back` alone is the control that makes a
          // reader press it to find out where it goes.
            aria-label={`Back to ${below.kind === "root" ? ROOT_TITLE[below.root] : below.kind === "thread" ? "Thread" : below.label}`}
            title={`Back to ${below.kind === "root" ? ROOT_TITLE[below.root] : below.kind === "thread" ? "Thread" : below.label}`}
            onClick={handlers.onBack}
          >←</button>
        )}
        <h2 className="pane-stack-title">{title}</h2>
        {slots.actions !== undefined && <div className="pane-stack-actions">{slots.actions}</div>}
        <button
          type="button"
          className="pane-stack-close"
          aria-label="Close the pane"
          aria-keyshortcuts={shortcutFor("close").ariaKeyShortcuts}
          title={shortcutTooltip("close", "Close the pane")}
          data-shortcut-home="close"
          onClick={handlers.onClose}
        >×</button>
      </div>
      {slots.tabs !== undefined && <div className="pane-stack-tabs">{slots.tabs}</div>}
    </div>
  );
};

/**
 * The pane's OWN header host, created once and reused.
 *
 * Preact's `render(vnode, parent)` treats a container it has not rendered into before as fair
 * game: it claims the parent's existing children as excess DOM and reuses one of them. `#pane`
 * already holds `#pane-body` and `#pane-changes` for exactly this reason -- see
 * `changes-pane.tsx`'s `CHANGES_HOST_ID`, which carries the measurement of what happened when
 * two callers appended into one parent and hoped.
 */
export const PANE_STACK_HOST_ID = "pane-stack-header-host";

const headerHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(`:scope > #${PANE_STACK_HOST_ID}`);
  const host = existing ?? paneEl.ownerDocument.createElement("div");
  if (existing === null) host.id = PANE_STACK_HOST_ID;
  // FIRST, EVERY TIME, and re-asserted rather than assumed. `prepend` on creation is not enough:
  // `pane.ts`'s `bodyHost` also prepends, so whichever runs LAST wins and the pane's own body
  // jumped in front of this header. Observed on the real page -- the header rendered BELOW the
  // thread, above the composer, which reads as a second footer rather than a header.
  // Re-prepending is idempotent and costs a node comparison; hoping about order costs a bug that
  // only appears once two callers both prepend.
  if (paneEl.firstElementChild !== host) paneEl.prepend(host);
  return host;
};

export const renderPaneStackHeader = (
  paneEl: HTMLElement,
  state: PaneStackState,
  handlers: PaneStackHandlers,
  slots: PaneHeaderSlots = {},
): void => {
  render(<Header state={state} handlers={handlers} slots={slots} />, headerHost(paneEl));
};
