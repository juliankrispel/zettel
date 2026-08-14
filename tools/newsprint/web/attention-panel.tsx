/** @jsxImportSource preact */
// tools/newsprint/web/attention-panel.tsx
//
// THE NOTIFICATIONS ROOT of the right pane: what you are OWED (direct mentions), who is claiming
// work right now, and who is here. It used to also carry a "Still unread" ledger of everything
// that merely happened -- that history moved to the Changes root (which carries its own
// unseen-activity dot), so this narrowed to two things: obligations and presence. The count is
// mentions and nothing else; seeing plain activity elsewhere is not a debt against your name. The
// model lives in `attention.ts`; this file only paints it.
//
// THE BELL AND ITS POPOVER RETIRED HERE (2026-08-13, the three-pane chrome). What is left is the
// three sections, painted into a host the caller hands over. That subtraction is the point, not a
// side effect of moving house:
//
//   * The popover decided its own openness (`state.open`, `onToggle`, `onDismiss`). The pane
//     stack decides openness now, and depth IS openness -- an empty stack is the only closed
//     (pane-stack.tsx). Keeping `open` here would leave two things both believing they decide
//     whether this surface is on screen, and they drift: the pane can be standing while this
//     module thinks it is shut, or the reverse.
//   * The popover installed document-level `pointerdown` and `Escape` listeners to dismiss
//     itself. Escape is a REGISTERED SHORTCUT owned by the stack (`shortcuts.ts`, id "close"),
//     and the stack's header draws the control that says so. A second Escape handler here would
//     close the pane from two places, which is the same duplicate-authority defect one level
//     down. There is no `useLayoutEffect` in this file for exactly that reason; do not add one.
//
// The distinction the roster draws is the load-bearing one. A seat in the butler's presence
// roster is connected right now. A seat that merely appears in the record wrote here once and
// may have been gone for a week. Collapsing those two into one "seats" list is what makes a
// roster lie, and it is why `zettel watch`'s dispatch rule -- which stands down when a seat
// looks present -- can be fooled into spawning nobody. They are rendered as two groups with
// different words, never one list with different opacity.
//
// Presence is an unauthenticated self-claim: the butler stores whatever `?as=` said, with no
// proof behind it (tools/butler/src/server.ts says so at the broadcast). This root inherits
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

/**
 * WHAT THIS ROOT CAN BE ASKED TO DO. There is deliberately no `onDismiss` and no `onToggle`:
 * closing is the pane stack's, written once for all three roots, and a handler here would be a
 * second answer to a question that already has one.
 */
export interface AttentionPanelHandlers {
  /** Explicit acknowledgement for the mentions currently owed. Showing them is not a read. */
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
 * What the bell says out loud.
 *
 * WHERE IT IS USED NOW: the masthead's **Notifications pane button**. The bell this module used
 * to draw is gone, but the button that opens this root is still a bell in every sense that
 * matters -- it is the thing that tells you, without opening anything, whether something is owed
 * to you. This function is that sentence, and it keeps its name because it keeps its meaning.
 *
 * It counts OBLIGATIONS -- mentions of this reader's seat -- and nothing else. It used to sum two
 * unlike things behind a parenthetical ("2 unread, including 1 mention of you"), which made both
 * numbers unreadable: neither could be acted on without first decomposing the other. What merely
 * HAPPENED lives in the Changes root, which shows the ink rather than a count. Two numbers, two
 * meanings.
 */
export const bellLabel = (model: AttentionModel): string => {
  if (model.unreadMentions === 0) return "attention: nothing for you";
  return model.unreadMentions === 1
    ? "attention: 1 mention of you"
    : `attention: ${model.unreadMentions} mentions of you`;
};

// A bare initial in a circle. Here it is always paired with the seat's full name in text; the
// hover-only form is for the cramped masthead, not for a pane with room to say the name.
const SeatChip = ({ seat }: { readonly seat: string }) => {
  const color = agentColor(seat);
  return (
    <span className="attention-seat" style={{ "--agent-color": color }} aria-hidden="true">
      {initialOf(seat)}
    </span>
  );
};

/**
 * A roster row: avatar, full seat name, and its status as TEXT.
 *
 * These were initial-only circles with the seat name in a hover tooltip, and the tooltip was
 * clipped -- the surface scrolls, and a scroll container cannot show an absolutely positioned
 * child that escapes its box. The fix is not to fight the clipping with fixed positioning and
 * JS measurement; it is to notice that the surface has room to simply SAY the name. That removes
 * the whole class of bug rather than relocating it, and it is better anyway: reading the roster
 * no longer requires hovering eight circles one at a time. The pane is wider than the popover
 * was, so nothing about the move brings the tooltip back.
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
  // exact ISO stamp rides on a native `title`: inside a scrolling pane a styled tooltip gets
  // clipped by the scroll box, and a native one is drawn by the browser outside the document
  // flow, so it cannot be.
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

/**
 * THE THREE SECTIONS, AND NOTHING AROUND THEM.
 *
 * No header, no title, no close control: the pane stack draws all three, once, for whichever
 * root is standing (`pane-stack.tsx`'s `Header`). A root that drew its own would give the reader
 * two ways out of one surface and the stack two places to be told about them.
 *
 * The wrapper exists so the sections have one styling handle and one thing to count -- a repaint
 * that left two of these behind would be invisible to `querySelector`, which is why the gate for
 * it counts rather than looks.
 */
const Root = ({ state, handlers, now }: {
  readonly state: AttentionPanelState;
  readonly handlers: AttentionPanelHandlers;
  readonly now?: number;
}) => {
  const triage = triageAttention(state.model);
  return (
    <div className="attention-root">
      <TriageSection
        heading="Needs you"
        empty="no direct mentions"
        items={triage.needsYou}
        now={now}
        onSelect={handlers.onSelect}
      />
      <WorkingNow working={state.working} onSelect={handlers.onSelectThread} />
      <Roster present={state.present} known={state.known} />
      {/* ACKNOWLEDGEMENT IS THIS ROOT'S ACT, not the stack's: the stack knows nothing about what
          any root shows, so it cannot know what marking it read would mean. */}
      {triage.needsYou.length > 0 && (
        <Button className="attention-mark-read" onClick={handlers.onMarkAllRead}>
          Mark mentions read
        </Button>
      )}
      <p className="attention-footnote">Grouped by thread and ordered by arrival. Times are the writer's own claim.</p>
    </div>
  );
};

/**
 * Paint the Notifications root into the host it is HANDED.
 *
 * It does not look the host up. A module that found its own container would be a second opinion
 * about where this root lives, and the wiring already has one -- `notificationsRootHost` below,
 * called by whoever owns the pane. The same reason `renderChangesPane` takes a host.
 */
export const renderAttentionPanel = (
  host: HTMLElement,
  state: AttentionPanelState,
  handlers: AttentionPanelHandlers,
  now?: number,
): void => {
  render(<Root state={state} handlers={handlers} now={now} />, host);
};

/**
 * The root's OWN host inside the pane, created once and reused.
 *
 * WHY THIS EXISTS, and why rendering into `#pane` directly is not the same thing. Preact's
 * `render(vnode, parent)` treats a container it has not rendered into before as fair game: it
 * claims the parent's existing children as "excess DOM" and reuses one of them for the new tree.
 * Measured against this exact dock (preact 10.29): rendering `<div class="changes">` into `#pane`
 * REBRANDED `#pane-body` -- id stripped, class overwritten -- because it is a `div` in the right
 * position. The Margin's host would have been eaten by the Changes pane.
 *
 * Three roots now share one frame, so the rule is three times as load-bearing as when
 * `changes-pane.tsx` first wrote it down: two callers must never append into one parent and hope.
 * This is that answer for the third occupant, and it is deliberately the same shape as
 * `CHANGES_HOST_ID` / `changesPaneHost` and `COMMENTS_HOST_ID` / `commentsRootHost` so that a
 * reader who has seen one has seen all three.
 */
export const NOTIFICATIONS_HOST_ID = "pane-notifications";

export const notificationsRootHost = (paneEl: HTMLElement): HTMLElement => {
  const existing = paneEl.querySelector<HTMLElement>(`#${NOTIFICATIONS_HOST_ID}`);
  if (existing !== null) return existing;
  const host = paneEl.ownerDocument.createElement("div");
  host.id = NOTIFICATIONS_HOST_ID;
  paneEl.append(host);
  return host;
};

/**
 * Unmount the root. Leaving a root behind means a hidden surface holding last week's roster --
 * a screen-reader tree that disagrees with the screen, and a presence list nobody is refreshing
 * still claiming seats are connected. The host element stays; only the tree inside it goes.
 */
export const clearNotificationsRoot = (paneEl: HTMLElement): void => {
  const host = paneEl.querySelector<HTMLElement>(`#${NOTIFICATIONS_HOST_ID}`);
  if (host !== null) render(null, host);
};
