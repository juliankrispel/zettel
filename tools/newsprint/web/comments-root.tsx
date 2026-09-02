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
import { ORPHAN_SENTENCE, summariseThread, type ThreadClassification, type ThreadView } from "./threads.ts";

export type CommentsTab = "open" | "resolved";

export interface CommentsRootState {
  readonly open: readonly ThreadView[];
  readonly resolved: readonly ThreadView[];
  readonly tab: CommentsTab;
  readonly unreadByThread: ReadonlyMap<string, number>;
  readonly activeHandle: string | null;
  /**
   * The reader's own seat, because "whose turn" is a question about THEM.
   *
   * A summary computed once for the record would get one of any two readers wrong: the thread
   * waiting on julian is not waiting on atlas, and both are looking at the same list.
   */
  readonly viewer: string;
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

const Row = ({ view, unread, active, viewer, onOpen }: {
  readonly view: ThreadView;
  readonly unread: number;
  readonly active: boolean;
  readonly viewer: string;
  readonly onOpen: (handle: string) => void;
}) => {
  // WHAT A THREAD IS CALLED. It used to be called by its opener -- "advisor/claude, 7 replies" --
  // which names the one participant you are certainly not answering, and says nothing about what
  // the conversation is ABOUT until the second line. For a conversation anchored to a document the
  // passage is the better identity, so it leads and the seat became its caption.
  //
  // `summariseThread` is shared with the prose anchor's chip so the two cannot disagree: the list
  // used to count `replies.length` (retracted turns included) while the chip counted live ones.
  const summary = summariseThread(view.thread, viewer);
  const size = summary.lastSpeaker === null
    ? "no turns yet"
    : `${summary.count} ${summary.count === 1 ? "turn" : "turns"}`;
  const record = view.scope === "record";
  const firstTurn = view.thread.replies.find((r) => !r.deleted);
  // WHAT LEADS THE ROW. An anchored thread is called by its passage. A record-scoped thread has
  // no passage and nothing was removed, so it leads with its opening turn's first line -- the
  // thing an "on" line would have quoted about THIS conversation -- and with nothing at all
  // before its first turn exists (spec §4.4). Never ORPHAN_SENTENCE: no prose died.
  const lead = record
    ? (firstTurn === undefined ? null : (firstTurn.text.split("\n")[0] ?? "").trim() || null)
    : (view.orphaned || view.thread.anchorText.trim() === "" ? ORPHAN_SENTENCE : view.thread.anchorText);
  const passage = view.thread.anchorText.trim() === "" ? "a removed passage" : view.thread.anchorText;
  const where = record ? "Thread to this record" : `Thread on ${passage}`;
  // A thread nobody has spoken in has no seat to name, so the row names none rather than
  // reporting an "unknown seat" -- which would describe a person who does not exist.
  const label = summary.lastSpeaker === null
    ? `${where}, no turns yet`
    : `${where}, ${size}, last from ${summary.lastSpeaker}`;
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
      {lead !== null && (
        <span className={`comments-row-anchor${!record && view.orphaned ? " is-orphaned" : ""}${record ? " comments-row-first" : ""}`}>{lead}</span>
      )}
      <span className="comments-row-head">
        {/* The same two channels the prose anchor uses: colour for whose turn, shape for
            person-or-agent -- and a third state for a thread nobody has spoken in, which has
            neither. A reader who cannot separate the two hues still has the shape. */}
        <span
          className="comments-row-turn"
          data-thread-turn={summary.lastSpeaker === null
            ? "none"
            : summary.yourTurn ? "yours" : "theirs"}
          {...(summary.lastSpeaker === null
            ? {}
            : { "data-thread-kind": summary.agentShaped ? "agent" : "person" })}
        />
        {summary.lastSpeaker !== null &&
          <span className="comments-row-author">{summary.lastSpeaker}</span>}
        <span className="comments-row-size">{size}</span>
        {unread > 0 && <span className="comments-row-unread">{unread} new</span>}
      </span>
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

/** Exported so `pane-chrome.tsx` can compose it into the pane's one tree. */
export const CommentsRoot = ({ state, handlers }: {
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
                viewer={state.viewer}
                onOpen={handlers.onOpenThread}
              />
            ))}
          </div>
        )}
    </div>
  );
};

/**
 * Paint the list into the host it is HANDED.
 *
 * This module used to own a `#pane-comments` host and the unmounter that emptied it, because
 * `render(vnode, parent)` claims a container's existing children as excess DOM the first time it
 * renders into one, so two roots sharing `#pane` would eat each other. That reasoning lives in
 * `pane-chrome.tsx`'s `chromeHost` now, which owns the pane's single tree; inside one tree the
 * renderer unmounts what it stops rendering, so there is nothing left here to clear by hand.
 */
export const renderCommentsRoot = (
  host: HTMLElement,
  state: CommentsRootState,
  handlers: CommentsRootHandlers,
): void => {
  render(<CommentsRoot state={state} handlers={handlers} />, host);
};
