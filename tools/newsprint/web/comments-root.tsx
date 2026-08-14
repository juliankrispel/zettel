/** @jsxImportSource preact */
// tools/newsprint/web/comments-root.tsx
//
// THE COMMENTS ROOT IS THE RIGHT-GUTTER RAIL, RELOCATED. Worth stating that way, because it turns
// what looks like an addition into a subtraction: the rail's job was *see every thread, jump to
// one*, and that is exactly what a list in the right pane is. Under a three-pane law a fourth
// column cannot survive; what the rail DID survives, and the column does not.
//
// What it stops doing is the part that made it a surface rather than an index:
//
//   * packing cards against their anchors' measured positions (`rail.ts`'s `measureAnchors` +
//     `placeCards`), which is what made it a layer floating over the document;
//   * collapsing into 2.75rem touch markers in the right margin below 760px;
//   * hiding resolved and orphaned threads behind a `<details>` whose open state was controlled
//     from a masthead button two regions away.
//
// TABS ARE JUSTIFIED HERE IN A WAY THEY WERE NOT IN THE CHANGES PANE, and the difference is the
// whole argument. The changes pane refused tabs because a tab strip over ONE set of acts is two
// sort orders wearing a mode. These are two DISJOINT SETS with different lifecycles: an open
// thread is work, a resolved one is an archive you visit deliberately.
import { render } from "preact";
import { ORPHAN_SENTENCE, type ThreadClassification, type ThreadView } from "./threads.ts";

export type CommentsTab = "open" | "resolved";

export interface CommentsRootState {
  readonly open: readonly ThreadView[];
  readonly resolved: readonly ThreadView[];
  readonly tab: CommentsTab;
  readonly unreadByThread: ReadonlyMap<string, number>;
  readonly activeHandle: string | null;
}

export interface CommentsRootHandlers {
  readonly onTab: (tab: CommentsTab) => void;
  readonly onOpenThread: (handle: string) => void;
}

/**
 * The rail's three states, re-cut into the two the tabs mean.
 *
 * THE RAIL PARTITIONED DIFFERENTLY, and for a reason that does not survive the move. It put
 * orphans in the collapsed group because an orphan has no anchor to sit beside -- a POSITIONING
 * problem, and the rail was a positioned surface. A list has no positions.
 *
 * So the cut here is lifecycle, and only lifecycle: `resolved` is resolved, and everything else
 * is open. An orphaned-but-unresolved thread is a LIVE conversation whose anchor died; filing it
 * under the archive is how a reader stops finding it. `ThreadView.open` is deliberately not the
 * predicate -- it means "open AND anchored", which is the rail's question, not this one.
 */
export const partitionThreads = (classification: ThreadClassification): {
  readonly open: readonly ThreadView[];
  readonly resolved: readonly ThreadView[];
} => {
  const all = [...classification.open, ...classification.group];
  return {
    open: all.filter((view) => !view.resolved),
    resolved: all.filter((view) => view.resolved),
  };
};

const Row = ({ view, unread, active, onOpen }: {
  readonly view: ThreadView;
  readonly unread: number;
  readonly active: boolean;
  readonly onOpen: (handle: string) => void;
}) => {
  const replies = view.thread.replies.length;
  const author = view.thread.replies[0]?.author ?? "unknown seat";
  const size = `${replies} ${replies === 1 ? "reply" : "replies"}`;
  const label = `Thread by ${author}, ${size}`;
  // An orphan's anchorText is the empty string, because `readThreads` resolves a dead anchor to
  // its collapse point. Rendering that as empty quotation marks would read as a bug; the
  // published sentence says what happened.
  const anchor = view.orphaned || view.thread.anchorText.trim() === ""
    ? ORPHAN_SENTENCE
    : view.thread.anchorText;
  return (
    <button
      type="button"
      className={`comments-row${view.orphaned ? " is-orphaned" : ""}${view.resolved ? " is-resolved" : ""}${unread > 0 ? " is-unread" : ""}`}
      data-thread={view.thread.handle}
      data-unread-count={unread > 0 ? String(unread) : undefined}
      aria-label={unread > 0 ? `${label}, ${unread} unread` : label}
      aria-current={active ? "true" : undefined}
      onClick={() => onOpen(view.thread.handle)}
    >
      <span className="comments-row-head">
        <span className="comments-row-author">{author}</span>
        <span className="comments-row-size">{size}</span>
        {unread > 0 && <span className="comments-row-unread">{unread} new</span>}
      </span>
      <span className={`comments-row-anchor${view.orphaned ? " is-orphaned" : ""}`}>{anchor}</span>
    </button>
  );
};

/**
 * The open/resolved split, for the pane stack's header slot.
 *
 * IN THE HEADER, not above the list. It sat inside the root's body, below the stack's header,
 * which put a title bar and a tab strip in two separate bands with a rule between them -- and on
 * a page where the header was already sticky, the tabs scrolled away from the title that named
 * them. They are one control surface, so they live in one.
 */
export const CommentsTabs = ({ state, onTab }: {
  readonly state: Pick<CommentsRootState, "open" | "resolved" | "tab">;
  readonly onTab: (tab: CommentsTab) => void;
}) => (
  <div className="comments-tabs" role="tablist" aria-label="Threads">
    {(["open", "resolved"] as const).map((tab) => (
      <button
        key={tab}
        type="button"
        role="tab"
        className={`comments-tab${state.tab === tab ? " is-current" : ""}`}
        aria-selected={state.tab === tab ? "true" : "false"}
        onClick={() => onTab(tab)}
      >
        {tab === "open" ? "Open" : "Resolved"}{" "}
        <span className="comments-tab-count">
          {tab === "open" ? state.open.length : state.resolved.length}
        </span>
      </button>
    ))}
  </div>
);

const Root = ({ state, handlers }: {
  readonly state: CommentsRootState;
  readonly handlers: CommentsRootHandlers;
}) => {
  const rows = state.tab === "open" ? state.open : state.resolved;
  return (
    <div className="comments-root">
      {rows.length === 0
        ? (
          <p className="comments-empty">
            {state.tab === "open" ? "no open threads" : "nothing resolved yet"}
          </p>
        )
        : (
          <div className="comments-list">
            {rows.map((view) => (
              <Row
                key={view.thread.handle}
                view={view}
                unread={state.unreadByThread.get(view.thread.handle) ?? 0}
                active={view.thread.handle === state.activeHandle}
                onOpen={handlers.onOpenThread}
              />
            ))}
          </div>
        )}
    </div>
  );
};

/**
 * The root's OWN host inside the pane, created once and reused.
 *
 * Same reasoning as `changes-pane.tsx`'s `CHANGES_HOST_ID`, and the same measurement behind it:
 * `render(vnode, parent)` claims a container's existing children as excess DOM the first time it
 * renders into it. Two roots sharing `#pane` directly would eat each other's hosts.
 */
export const COMMENTS_HOST_ID = "pane-comments";

export const commentsRootHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(`#${COMMENTS_HOST_ID}`);
  if (existing !== null) return existing;
  const host = paneEl.ownerDocument.createElement("div");
  host.id = COMMENTS_HOST_ID;
  paneEl.append(host);
  return host;
};

export const renderCommentsRoot = (
  host: HTMLElement,
  state: CommentsRootState,
  handlers: CommentsRootHandlers,
): void => {
  render(<Root state={state} handlers={handlers} />, host);
};

/** Unmount the list. A hidden pane holding a stale roster is a tree that disagrees with the screen. */
export const clearCommentsRoot = (paneEl: HTMLElement): void => {
  const host = paneEl.querySelector<HTMLElement>(`#${COMMENTS_HOST_ID}`);
  if (host !== null) render(null, host);
};
