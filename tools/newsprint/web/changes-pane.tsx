/** @jsxImportSource preact */
// tools/newsprint/web/changes-pane.tsx
//
// The record talking about the document, in one time-ordered ledger. Newest act first.
//
// NO TABS, NO SORT CONTROL, NO MODE SELECTOR. A tab strip with one live option is furniture,
// and a mode implies a persistence question ("does it stick, per record or globally?") that
// not having modes deletes. Scope (below) is a STATE the reader can see and clear, not a mode.
//
// TWO RULES THIS FILE MUST NOT BREAK:
//
// (1) UNREAD IS FILE IDENTITY. `readFiles` is the reader-local set of transaction filenames the
//     bell already keeps (attention-persistence.ts). A late-merged offline transaction carries
//     a LOW sequence and is unread the moment it arrives, which is exactly what a seq watermark
//     cannot express -- that module's own header says so. Never derive unread from an index,
//     a count, or arithmetic on either.
// (2) RENDERING AN ACT DOES NOT ACKNOWLEDGE IT. The excerpt below is not the block. Only the
//     block itself, staying readable in the viewport, acknowledges an arrival
//     (attention-read.ts). This module therefore takes NO acknowledgement callback -- it cannot
//     acknowledge anything, which is stronger than remembering not to.
import { agentColor } from "@zettel/marginalia";
import { Fragment, render } from "preact";
import { activityNoun } from "./activity.ts";
import { formatClaimedTime } from "./attribution.ts";
import type { ActBlock, ActInk, ChangeAct } from "./changes.ts";
import { initialOf } from "./mention-menu.ts";

export interface ChangesPaneState {
  /** Newest arrival first, as `buildChangeActs` returns them. */
  readonly acts: readonly ChangeAct[];
  /** The reader-local read set, straight off `AttentionReadLedger.readFiles`. One set, two consumers. */
  readonly readFiles: ReadonlySet<string>;
  /** The block handle the pane is scoped to, or null for the whole ledger. */
  readonly scope: string | null;
  /** A human-readable name for the scoped block, when one is available. */
  readonly scopeLabel?: string;
  readonly selected: string | null;
  /**
   * The SELECTED act's ink, and only its ink.
   *
   * The caller computes it through `actInk`, which replays the document twice. Keeping that
   * read outside the view is what stops a ledger of two hundred acts from replaying the record
   * four hundred times to paint a list nobody has selected anything in.
   */
  readonly ink: readonly ActInk[];
}

export interface ChangesPaneHandlers {
  readonly onSelect: (file: string) => void;
  readonly onClearScope: () => void;
  readonly onClose: () => void;
}

const SeatChip = ({ seat }: { readonly seat: string }) => (
  <span className="changes-seat-chip" style={{ "--agent-color": agentColor(seat) }} aria-hidden="true">
    {initialOf(seat)}
  </span>
);

const Seat = ({ act }: { readonly act: ChangeAct }) => act.agentShaped
  ? <em className="changes-seat">{act.seat}</em>
  : <span className="changes-seat">{act.seat}</span>;

/**
 * Where the act landed. The heading is what a reader recognizes; the handle is what the page
 * can be scrolled to, and it rides on a data attribute so the wiring never has to re-derive it.
 */
const Where = ({ block }: { readonly block: ActBlock }) => (
  <span className="changes-act-where" data-handle={block.handle} data-key={block.key}>
    {block.heading ?? "before the first heading"}
  </span>
);

/**
 * The ink, inside the pane. An empty side is rendered as an explicit absence rather than as a
 * blank line: "" means the block did not exist yet, or no longer does, and a reader cannot tell
 * those from a rendering bug unless the pane says which it is.
 */
const Ink = ({ ink }: { readonly ink: ActInk }) => (
  <div className="changes-ink">
    <p className={`changes-ink-line${ink.before === "" ? " is-absent" : ""}`}>
      <span className="changes-ink-label" aria-hidden="true">−</span>
      <span className="changes-ink-before">{ink.before}</span>
      {ink.before === "" && <span className="changes-ink-absent">(did not exist)</span>}
    </p>
    <p className={`changes-ink-line${ink.after === "" ? " is-absent" : ""}`}>
      <span className="changes-ink-label" aria-hidden="true">+</span>
      <span className="changes-ink-after">{ink.after}</span>
      {ink.after === "" && <span className="changes-ink-absent">(removed)</span>}
    </p>
  </div>
);

const Act = ({ act, unread, selected, ink, onSelect }: {
  readonly act: ChangeAct;
  readonly unread: boolean;
  readonly selected: boolean;
  readonly ink: readonly ActInk[];
  readonly onSelect: (file: string) => void;
}) => {
  // `formatClaimedTime` already returns "time unclaimed" for an absent claim, which is the
  // honest string. The exact ISO stamp rides on a native `title`: a styled tooltip would be
  // clipped by the pane's own scroll box, and a native one is drawn outside the document flow.
  const claimed = formatClaimedTime(act.claimedTime);
  return (
    <li
      className={`changes-act${unread ? " is-unread" : ""}${selected ? " is-selected" : ""}`}
      data-file={act.file}
      data-activity={act.kind}
    >
      <button type="button" className="changes-act-go" onClick={() => onSelect(act.file)}>
        <SeatChip seat={act.seat} />
        <span className="changes-act-body">
          <span className="changes-act-summary">
            <Seat act={act} />
            {" · "}
            {activityNoun(act.kind, 1)}
          </span>
          {act.blocks.length > 0 && (
            <span className="changes-act-places">
              {act.blocks.map((block, index) => (
                <span key={block.key}>{index > 0 ? ", " : ""}<Where block={block} /></span>
              ))}
            </span>
          )}
          {act.message !== undefined && (
            <span className="changes-act-message" title="the writer's own words, not a description of the ops">
              “{act.message}”
            </span>
          )}
          <span className="changes-act-when" title={`claimed by the writer: ${claimed.exact}`}>
            {claimed.text}
          </span>
        </span>
      </button>
      {selected && (
        <>
          {ink.map((line) => <Ink key={line.key} ink={line} />)}
          {/* Reserved, not delivered. Doctrine already banked: a revert is an attributed
              counter-write, never history rewriting -- so the control exists to say the slice
              knows where it goes, and is disabled to say it is not this slice. */}
          <button
            type="button"
            className="changes-revert"
            disabled
            title="Revert arrives in a later slice — it is an attributed counter-write, never a rewrite of history"
          >
            Revert this act
          </button>
        </>
      )}
    </li>
  );
};

/**
 * Where the reader was last: the boundary between unread and read acts.
 *
 * INVARIANT: no unread act ever sits below the rule. That is the whole meaning of the line --
 * "everything below this, you have already read" -- so the rule is anchored to the OLDEST
 * unread act, not to the first (newest) read one.
 *
 * Read acts MAY appear above the rule, and that is correct, not a bug: `markOwnArrivalRead`
 * (GATE 2) puts your own act into `readFiles` the instant it echoes back, and acts render
 * newest-first, so your own act can sit read at the very HEAD of the list while an older act
 * from another seat, further down, is still genuinely unread. A prefix-scan implementation --
 * "the boundary is one before the first read act" -- silently assumes `readFiles` is a
 * contiguous suffix of arrival order, and stops at that head read act even when unread acts
 * remain beneath it. Fix round 1 replaced that scan with this one; do not revert it back to a
 * prefix assumption, however tempting the earlier code reads.
 *
 * A boundary, not a timestamp -- and therefore drawn only when there IS one:
 * - no unread act at all (`lastUnread` not found) -> nothing is new, no line.
 * - the OLDEST act is itself unread (`lastUnread === acts.length - 1`) -> there is no read act
 *   beneath any unread one, so there is nothing to mark "last read" against; a rule at the very
 *   bottom of the list would be noise, not information.
 */
const boundaryAfter = (acts: readonly ChangeAct[], readFiles: ReadonlySet<string>): number | null => {
  let lastUnread = -1;
  for (let index = acts.length - 1; index >= 0; index--) {
    if (!readFiles.has(acts[index]!.file)) { lastUnread = index; break; }
  }
  if (lastUnread === -1) return null;                  // everything read
  if (lastUnread === acts.length - 1) return null;      // the oldest act is itself unread
  return lastUnread;
};

const Pane = ({ state, handlers }: {
  readonly state: ChangesPaneState;
  readonly handlers: ChangesPaneHandlers;
}) => {
  const boundary = boundaryAfter(state.acts, state.readFiles);
  return (
    <div className="changes">
      <div className="changes-header">
        <h2 className="changes-title">Changes</h2>
        <button type="button" className="changes-close" aria-label="Close changes" title="Close changes" onClick={handlers.onClose}>×</button>
      </div>
      {state.scope !== null && (
        <p className="changes-scope" data-handle={state.scope}>
          Showing {state.scopeLabel ?? "one block"} — {state.acts.length} {state.acts.length === 1 ? "act" : "acts"}
          {" · "}
          <button type="button" className="changes-scope-clear" onClick={handlers.onClearScope}>show all</button>
        </p>
      )}
      {state.acts.length === 0
        ? <p className="changes-empty">nothing has happened here yet</p>
        : (
          <ol className="changes-list">
            {/* The key belongs on the MAPPED element -- the Fragment -- not on a child inside
                it. A keyless fragment in a `.map` reconciles by position, which is exactly wrong
                for a list whose head grows as new acts arrive. */}
            {state.acts.map((act, index) => (
              <Fragment key={act.file}>
                <Act
                  act={act}
                  unread={!state.readFiles.has(act.file)}
                  selected={state.selected === act.file}
                  ink={state.selected === act.file ? state.ink : []}
                  onSelect={handlers.onSelect}
                />
                {boundary === index && <li className="changes-last-read" aria-label="where you were last" />}
              </Fragment>
            ))}
          </ol>
        )}
      <p className="changes-footnote">Ordered by arrival. Times are the writer's own claim.</p>
    </div>
  );
};

export const renderChangesPane = (
  host: HTMLElement,
  state: ChangesPaneState,
  handlers: ChangesPaneHandlers,
): void => {
  render(<Pane state={state} handlers={handlers} />, host);
};

/**
 * The pane's OWN host element inside the dock, created once and reused.
 *
 * WHY THIS EXISTS, and why rendering into `#pane` directly is not the same thing. Preact's
 * `render(vnode, parent)` treats a container it has not rendered into before as fair game: it
 * claims the parent's existing children as "excess DOM" and reuses one of them for the new
 * tree. Measured against this exact dock (preact 10.29): rendering `<div class="changes">`
 * into `#pane` REBRANDED `#pane-body` -- id stripped, class overwritten -- because it is a
 * `div` in the right position. The Margin's host would have been eaten by the Changes pane.
 *
 * `pane.ts` already answered this for the Margin with `bodyHost`, and its comment says why in
 * the same words: two callers must never append into one parent and hope. This is that answer
 * for the second occupant. Gated in changes-wiring.test.ts.
 */
export const CHANGES_HOST_ID = "pane-changes";

export const changesPaneHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(`#${CHANGES_HOST_ID}`);
  if (existing !== null) return existing;
  const host = paneEl.ownerDocument.createElement("div");
  host.id = CHANGES_HOST_ID;
  paneEl.append(host);
  return host;
};

/**
 * Unmount the ledger. Closing the dock must leave no stale acts behind it -- the next occupant
 * shares this frame, and a hidden pane holding last week's list is a screen-reader tree that
 * disagrees with the screen.
 */
export const clearChangesPane = (paneEl: HTMLElement): void => {
  const host = paneEl.querySelector<HTMLElement>(`#${CHANGES_HOST_ID}`);
  if (host !== null) render(null, host);
};
