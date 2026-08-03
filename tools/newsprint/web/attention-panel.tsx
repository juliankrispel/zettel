/** @jsxImportSource preact */
// tools/newsprint/web/attention-panel.tsx
//
// The attention panel: roster on top (who is present NOW), activity feed below, unread badge
// on the bell. The model lives in `attention.ts`; this file only paints it.
//
// The distinction the roster draws is the load-bearing one. A seat in the butler's presence
// roster is connected right now. A seat that merely appears in the record wrote here once and
// may have been gone for a week. Collapsing those two into one "seats" list is what makes a
// roster lie, and it is why `zettel watch`'s dispatch rule -- which stands down when a seat
// looks present -- can be fooled into spawning nobody. They are rendered as two groups with
// different words, never one list with different opacity.
//
// Presence is an unauthenticated self-claim: the butler stores whatever `?as=` said, with no
// proof behind it (tools/butler/src/server.ts says so at the broadcast). This panel inherits
// that and must not be read as identity evidence.

import { agentColor } from "@zettel/marginalia";
import { render } from "preact";
import { formatClaimedTime } from "./attribution.ts";
import { entryHasTarget, entrySummary, type AttentionModel, type FeedEntry } from "./attention.ts";
import { initialOf } from "./mention-menu.ts";
import { Button } from "./ui.tsx";

export interface AttentionPanelState {
  readonly model: AttentionModel;
  /** Seats the butler currently reports as connected. */
  readonly present: readonly string[];
  /** Seats that have written into this record. Historical, not proof of presence. */
  readonly known: readonly string[];
  readonly open: boolean;
  readonly reader: string | null;
  /**
   * The reader's read-watermark, as an ARRIVAL INDEX. It is passed in rather than derived
   * from `model.unreadCount`, because entry counts and arrival indices are different spaces
   * once bursts coalesce -- nine arrivals can be one entry, so no arithmetic on the entry
   * count can recover which arrivals were read.
   */
  readonly watermark: number;
}

export interface AttentionPanelHandlers {
  readonly onToggle: () => void;
  /** Dismiss without toggling -- outside click, Escape. Separate so it stays idempotent. */
  readonly onDismiss: () => void;
  /** Take the reader to whatever this entry is about. */
  readonly onSelect: (entry: FeedEntry) => void;
}

/** Seats that wrote here but are not connected now. Never merged with `present`. */
export const dormantSeats = (present: readonly string[], known: readonly string[]): readonly string[] => {
  const live = new Set(present);
  return [...new Set(known)].filter((s) => !live.has(s)).sort((a, b) => a.localeCompare(b));
};

/**
 * What the bell says out loud. Mentions lead when there are any: an unread mention is
 * addressed to you personally and a plain activity count would bury it in the same breath the
 * feed refuses to bury it in.
 */
export const bellLabel = (model: AttentionModel): string => {
  if (model.unreadCount === 0) return "attention: nothing new";
  const activity = `${model.unreadCount} unread`;
  if (model.unreadMentions === 0) return `attention: ${activity}`;
  const m = model.unreadMentions === 1 ? "1 mention of you" : `${model.unreadMentions} mentions of you`;
  return `attention: ${activity}, including ${m}`;
};

// A bare initial in a circle. Inside the popover it is paired with the seat's full name in
// text; the hover-only form is for the cramped masthead, not for here.
const SeatChip = ({ seat }: { readonly seat: string }) => {
  const color = agentColor(seat);
  return (
    <span className="attention-seat" style={{ borderColor: color, color }} aria-hidden="true">
      {initialOf(seat)}
    </span>
  );
};

/**
 * A roster row: avatar, full seat name, and its status as TEXT.
 *
 * These were initial-only circles with the seat name in a hover tooltip, and the tooltip was
 * clipped -- the popover scrolls, and a scroll container cannot show an absolutely positioned
 * child that escapes its box. The fix is not to fight the clipping with fixed positioning and
 * JS measurement; it is to notice that a 21rem popover has room to simply SAY the name. That
 * removes the whole class of bug rather than relocating it, and it is better anyway: reading
 * the roster no longer requires hovering eight circles one at a time.
 */
const SeatRow = ({ seat, status }: { readonly seat: string; readonly status: string }) => (
  <li className="attention-seat-row">
    <SeatChip seat={seat} />
    <span className="attention-seat-name">{seat}</span>
    <span className="attention-seat-status">{status}</span>
  </li>
);

const Roster = ({ present, known }: { readonly present: readonly string[]; readonly known: readonly string[] }) => {
  const dormant = dormantSeats(present, known);
  return (
    <div className="attention-roster">
      <h3 className="attention-heading">Present now</h3>
      {present.length === 0
        ? <p className="attention-empty">nobody is connected</p>
        : (
          <ul className="attention-seat-list">
            {present.map((s) => <SeatRow key={s} seat={s} status="connected" />)}
          </ul>
        )}
      {dormant.length > 0 && (
        <>
          <h3 className="attention-heading">Wrote here before</h3>
          <ul className="attention-seat-list attention-roster-dormant">
            {dormant.map((s) => <SeatRow key={s} seat={s} status="not connected" />)}
          </ul>
        </>
      )}
    </div>
  );
};

const Entry = ({ entry, unread, now, onSelect }: {
  readonly entry: FeedEntry;
  readonly unread: boolean;
  readonly now?: number;
  readonly onSelect: (entry: FeedEntry) => void;
}) => {
  // The claimed time is rendered as a LABEL and never as the ordering. `formatClaimedTime`
  // already says "time unclaimed" when a writer claimed none, which is the honest string. The
  // exact ISO stamp rides on a native `title`: inside a scrolling popover a styled tooltip
  // gets clipped by the scroll box, and a native one is drawn by the browser outside the
  // document flow, so it cannot be.
  const claimed = formatClaimedTime(entry.claimedLast, now);
  const targeted = entryHasTarget(entry);
  const body = (
    <>
      <SeatChip seat={entry.seat} />
      <span className="attention-entry-body">
        <span className="attention-entry-summary">{entrySummary(entry)}</span>
        {entry.mentionsYou && <span className="attention-entry-badge">mentions you</span>}
        <span className="attention-entry-claimed" title={`claimed by the writer: ${claimed.exact}`}>
          {claimed.text}
        </span>
      </span>
    </>
  );
  return (
    <li
      className={`attention-entry${unread ? " attention-entry-unread" : ""}${entry.mentionsYou ? " attention-entry-mention" : ""}`}
      data-file={entry.id}
      data-activity={entry.activity}
    >
      {/* An entry with nowhere to go is NOT a button. A control that looks clickable and does
          nothing teaches the reader that the panel is broken; a plain row teaches nothing. */}
      {targeted
        ? (
          <button
            type="button"
            className="attention-entry-go"
            onClick={() => onSelect(entry)}
            title={entry.thread === undefined ? "go to this change" : "open this thread"}
          >
            {body}
          </button>
        )
        : <span className="attention-entry-go attention-entry-inert">{body}</span>}
    </li>
  );
};

const Panel = ({ state, handlers, now }: {
  readonly state: AttentionPanelState;
  readonly handlers: AttentionPanelHandlers;
  readonly now?: number;
}) => {
  const { model } = state;
  return (
    <div className="attention">
      <Button
        className="attention-bell"
        aria-expanded={state.open}
        aria-label={bellLabel(model)}
        tooltip={bellLabel(model)}
        onClick={handlers.onToggle}
      >
        <span aria-hidden="true">🔔</span>
        {model.unreadCount > 0 && (
          <span className={`attention-badge${model.unreadMentions > 0 ? " attention-badge-mention" : ""}`}>
            {model.unreadCount}
          </span>
        )}
      </Button>
      {state.open && (
        <div className="attention-popover" role="group" aria-label="attention">
          <Roster present={state.present} known={state.known} />
          <h3 className="attention-heading">Activity</h3>
          {model.entries.length === 0
            ? <p className="attention-empty">nothing has arrived yet</p>
            : (
              <ol className="attention-feed">
                {model.entries.map((e) => (
                  <Entry
                    key={e.id}
                    entry={e}
                    unread={e.lastArrival > state.watermark}
                    now={now}
                    onSelect={handlers.onSelect}
                  />
                ))}
              </ol>
            )}
          <p className="attention-footnote">Ordered by arrival. Times are the writer's own claim.</p>
        </div>
      )}
    </div>
  );
};

// Document-level dismissal is installed only while the popover is actually open, and torn down
// the moment it closes -- a panel that is shut has no business listening to the whole document.
// Keyed by host so repeated renders replace the listener rather than stacking one per repaint;
// same discipline as attribution.ts's `hoverCleanup`.
const dismissCleanup = new WeakMap<HTMLElement, () => void>();

const syncDismissListeners = (host: HTMLElement, open: boolean, onDismiss: () => void): void => {
  dismissCleanup.get(host)?.();
  dismissCleanup.delete(host);
  if (!open) return;

  const doc = host.ownerDocument;
  // `pointerdown`, not `click`: dismissing on the press matches every other menu on the
  // platform, and it fires before a click on the underlying page is delivered, so the first
  // click outside dismisses AND does its normal job instead of being swallowed.
  const onPointerDown = (event: Event): void => {
    const target = event.target;
    // Clicks anywhere in the attention host -- including the bell -- are handled by their own
    // controls. Dismissing here too would fight the bell's toggle and it would never open.
    if (target instanceof Node && host.contains(target)) return;
    onDismiss();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") onDismiss();
  };

  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("keydown", onKeyDown);
  dismissCleanup.set(host, () => {
    doc.removeEventListener("pointerdown", onPointerDown, true);
    doc.removeEventListener("keydown", onKeyDown);
  });
};

export const renderAttentionPanel = (
  host: HTMLElement,
  state: AttentionPanelState,
  handlers: AttentionPanelHandlers,
  now?: number,
): void => {
  render(<Panel state={state} handlers={handlers} now={now} />, host);
  syncDismissListeners(host, state.open, handlers.onDismiss);
};
