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
import { entrySummary, type AttentionModel, type FeedEntry } from "./attention.ts";
import { initialOf } from "./mention-menu.ts";
import { Button, Tooltip } from "./ui.tsx";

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

const SeatChip = ({ seat, title }: { readonly seat: string; readonly title: string }) => {
  const color = agentColor(seat);
  return (
    <span className="attention-seat" style={{ borderColor: color, color }}>
      <Tooltip label={title}>{(p) => <span {...p}>{initialOf(seat)}</span>}</Tooltip>
    </span>
  );
};

const Roster = ({ present, known }: { readonly present: readonly string[]; readonly known: readonly string[] }) => {
  const dormant = dormantSeats(present, known);
  return (
    <div className="attention-roster">
      <div className="attention-roster-group">
        <h3 className="attention-heading">Present now</h3>
        {present.length === 0
          ? <span className="attention-empty">nobody is connected</span>
          : present.map((s) => <SeatChip key={s} seat={s} title={`${s} · connected now`} />)}
      </div>
      {dormant.length > 0 && (
        <div className="attention-roster-group attention-roster-dormant">
          <h3 className="attention-heading">Wrote here before</h3>
          {dormant.map((s) => <SeatChip key={s} seat={s} title={`${s} · not connected`} />)}
        </div>
      )}
    </div>
  );
};

const Entry = ({ entry, unread, now }: {
  readonly entry: FeedEntry;
  readonly unread: boolean;
  readonly now?: number;
}) => {
  // The claimed time is rendered as a LABEL and never as the ordering. `formatClaimedTime`
  // already says "time unclaimed" when a writer claimed none, which is the honest string.
  const claimed = formatClaimedTime(entry.claimedLast, now);
  return (
    <li
      className={`attention-entry${unread ? " attention-entry-unread" : ""}${entry.mentionsYou ? " attention-entry-mention" : ""}`}
      data-file={entry.id}
    >
      <SeatChip seat={entry.seat} title={entry.seat} />
      <span className="attention-entry-body">
        <span className="attention-entry-summary">{entrySummary(entry)}</span>
        {entry.mentionsYou && <span className="attention-entry-badge">mentions you</span>}
        <Tooltip label={`claimed by the writer: ${claimed.exact}`}>
          {(p) => <span {...p} className="attention-entry-claimed">{claimed.text}</span>}
        </Tooltip>
      </span>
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
                  <Entry key={e.id} entry={e} unread={e.lastArrival > state.watermark} now={now} />
                ))}
              </ol>
            )}
          <p className="attention-footnote">Ordered by arrival. Times are the writer's own claim.</p>
        </div>
      )}
    </div>
  );
};

export const renderAttentionPanel = (
  host: HTMLElement,
  state: AttentionPanelState,
  handlers: AttentionPanelHandlers,
  now?: number,
): void => {
  render(<Panel state={state} handlers={handlers} now={now} />, host);
};
