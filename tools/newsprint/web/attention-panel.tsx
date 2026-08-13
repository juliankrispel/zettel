/** @jsxImportSource preact */
// tools/newsprint/web/attention-panel.tsx
//
// The attention panel: actionable triage first, roster context second, unread badge on the bell.
// The model lives in `attention.ts`; this file only paints it.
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
import {
  attentionItemSummary,
  triageAttention,
  type AttentionItem,
  type AttentionModel,
} from "./attention.ts";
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
  /** Working claims are ephemeral butler state, grouped here by durable thread address. */
  readonly working: readonly WorkingThread[];
}

export interface WorkingThread {
  readonly thread: string;
  readonly seats: readonly string[];
  readonly since: number;
  /** The waking turn's own words, when the transaction can be read. */
  readonly mandate?: string;
  /**
   * WHICH thread this is, in words. Every row in this section is keyed by `thread` and
   * navigates to it, and until 2026-08-13 none of them SHOWED it: the seat was rendered twice
   * (chip and label) and the thread not at all, so one seat working in two threads produced two
   * rows that were pixel-identical and went to different places. The only way to tell them
   * apart was to click one.
   *
   * Never optional in effect: `groupWorkingClaims` falls back to the handle when no anchor text
   * is available, because a row that cannot say which thread it is has no reason to be a
   * separate row.
   */
  readonly summary: string;
}

export const groupWorkingClaims = (
  claims: readonly {
    readonly seat: string;
    readonly thread: string;
    readonly since: number;
    readonly mandate?: string;
  }[],
  /**
   * The commented prose a thread is anchored to, when the document can supply it. Absence is
   * ordinary — an orphaned thread has no anchor text left — so the fallback is the handle
   * rather than an empty string: distinguishable beats pretty.
   */
  summaryFor: (thread: string) => string | undefined = () => undefined,
): readonly WorkingThread[] => {
  const label = (thread: string): string => {
    const text = summaryFor(thread)?.trim();
    return text === undefined || text === "" ? thread : text;
  };
  const byThread = new Map<string, WorkingThread>();
  for (const claim of claims) {
    const current = byThread.get(claim.thread);
    if (current === undefined) {
      byThread.set(claim.thread, {
        thread: claim.thread,
        seats: [claim.seat],
        since: claim.since,
        summary: label(claim.thread),
        ...(claim.mandate === undefined ? {} : { mandate: claim.mandate }),
      });
      continue;
    }
    byThread.set(claim.thread, {
      ...current,
      seats: current.seats.includes(claim.seat) ? current.seats : [...current.seats, claim.seat],
      since: Math.min(current.since, claim.since),
      ...(current.mandate !== undefined
        ? { mandate: current.mandate }
        : claim.mandate === undefined ? {} : { mandate: claim.mandate }),
    });
  }
  return [...byThread.values()].sort((a, b) => a.since - b.since || a.thread.localeCompare(b.thread));
};

export interface AttentionPanelHandlers {
  readonly onToggle: () => void;
  /** Dismiss without toggling -- outside click, Escape. Separate so it stays idempotent. */
  readonly onDismiss: () => void;
  /** Explicit acknowledgement for everything currently unread. Opening alone is not a read. */
  readonly onMarkAllRead: () => void;
  /** Take the reader to every concrete unread target represented by this grouped item. */
  readonly onSelect: (item: AttentionItem) => void;
  /** Open a thread that another seat currently claims to be working in. */
  readonly onSelectThread: (thread: string) => void;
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
    <span className="attention-seat" style={{ "--agent-color": color }} aria-hidden="true">
      {initialOf(seat)}
    </span>
  );
};

const AttentionIcon = () => (
  <svg className="attention-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
    <path d="M10 21h4" />
  </svg>
);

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

const Entry = ({ item, now, onSelect }: {
  readonly item: AttentionItem;
  readonly now?: number;
  readonly onSelect: (item: AttentionItem) => void;
}) => {
  // The claimed time is rendered as a LABEL and never as the ordering. `formatClaimedTime`
  // already says "time unclaimed" when a writer claimed none, which is the honest string. The
  // exact ISO stamp rides on a native `title`: inside a scrolling popover a styled tooltip
  // gets clipped by the scroll box, and a native one is drawn by the browser outside the
  // document flow, so it cannot be.
  const claimed = formatClaimedTime(item.claimedLast, now);
  const body = (
    <>
      <SeatChip seat={item.seats[0]!} />
      <span className="attention-entry-body">
        <span className="attention-entry-summary">{attentionItemSummary(item)}</span>
        {item.mentionsYou && <span className="attention-entry-badge">mentions you</span>}
        <span className="attention-entry-claimed" title={`claimed by the writer: ${claimed.exact}`}>
          {claimed.text}
        </span>
      </span>
    </>
  );
  return (
    <li
      className={`attention-entry attention-entry-unread${item.mentionsYou ? " attention-entry-mention" : ""}`}
      data-file={item.id}
      data-thread={item.thread}
      data-activity={item.activities.map((part) => part.activity).join(" ")}
    >
      <button
        type="button"
        className="attention-entry-go"
        onClick={() => onSelect(item)}
        title={item.thread !== undefined ? "open this thread" : item.anchor !== undefined ? "go to this change" : "go to record"}
      >
        {body}
      </button>
    </li>
  );
};

const TriageSection = ({ heading, empty, items, now, onSelect }: {
  readonly heading: string;
  readonly empty: string;
  readonly items: readonly AttentionItem[];
  readonly now?: number;
  readonly onSelect: (item: AttentionItem) => void;
}) => (
  <section className="attention-section">
    <h3 className="attention-heading">{heading}</h3>
    {items.length === 0
      ? <p className="attention-empty">{empty}</p>
      : (
        <ol className="attention-feed">
          {items.map((item) => <Entry key={item.id} item={item} now={now} onSelect={onSelect} />)}
        </ol>
      )}
  </section>
);

const WorkingNow = ({ working, onSelect }: {
  readonly working: readonly WorkingThread[];
  readonly onSelect: (thread: string) => void;
}) => (
  <section className="attention-section">
    <h3 className="attention-heading">Working now</h3>
    {working.length === 0
      ? <p className="attention-empty">no thread is claimed</p>
      : (
        <ul className="attention-working-list">
          {working.map((item) => {
            const label = item.seats.length === 1 ? item.seats[0]! : `${item.seats.length} collaborators`;
            return (
              <li className="attention-working" key={item.thread} data-thread={item.thread}>
                <button
                  type="button"
                  className="attention-entry-go attention-working-go"
                  onClick={() => onSelect(item.thread)}
                  title="open this thread"
                >
                  <SeatChip seat={item.seats[0]!} />
                  <span className="attention-entry-body">
                    <span className="attention-entry-summary">{label}</span>
                    {/* The thread, in words. Without this the seat is the only text in the row,
                        so two threads worked by one seat render identically -- see WorkingThread.summary. */}
                    <span className="attention-working-status">working in "{item.summary}"</span>
                    {item.mandate !== undefined && (
                      <span className="attention-working-mandate">{item.mandate}</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
  </section>
);

const Panel = ({ state, handlers, now }: {
  readonly state: AttentionPanelState;
  readonly handlers: AttentionPanelHandlers;
  readonly now?: number;
}) => {
  const { model } = state;
  const triage = triageAttention(model);
  return (
    <div
      className="attention"
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (state.open && (!(next instanceof Node) || !event.currentTarget.contains(next))) handlers.onDismiss();
      }}
    >
      <Button
        className="attention-bell"
        aria-expanded={state.open}
        aria-label={bellLabel(model)}
        tooltip={bellLabel(model)}
        onClick={handlers.onToggle}
      >
        <AttentionIcon />
        {model.unreadCount > 0 && (
          <span className={`attention-badge${model.unreadMentions > 0 ? " attention-badge-mention" : ""}`}>
            {model.unreadCount}
          </span>
        )}
      </Button>
      {state.open && (
        <div className="attention-popover" role="group" aria-label="attention triage">
          <TriageSection
            heading="Needs you"
            empty="no direct mentions"
            items={triage.needsYou}
            now={now}
            onSelect={handlers.onSelect}
          />
          <WorkingNow working={state.working} onSelect={handlers.onSelectThread} />
          <TriageSection
            heading="Still unread"
            empty="nothing unread"
            items={triage.since}
            now={now}
            onSelect={handlers.onSelect}
          />
          <Roster present={state.present} known={state.known} />
          {model.unreadCount > 0 && (
            <Button className="attention-mark-read" onClick={handlers.onMarkAllRead}>
              Mark all read
            </Button>
          )}
          <p className="attention-footnote">Grouped by thread and ordered by arrival. Times are the writer's own claim.</p>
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
