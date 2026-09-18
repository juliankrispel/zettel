/** @jsxImportSource preact */
import { agentColor } from "@zettel/marginalia";
import { Bot } from "lucide-preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { SeatInitial } from "./seat-initial.tsx";
import { Button, Tooltip } from "./ui.tsx";

export interface RecordToolsOptions {
  readonly docDir: string | null;
  readonly butler: string;
  readonly cli?: string;
  readonly regime?: "sealed" | "clear";
}

export interface PresenceSeat {
  readonly status?: "listening";
  readonly agent: string;
  readonly since: number;
  /** False when this seat is represented by a work claim but is not in the live roster. */
  readonly connected?: boolean;
  /** The durable thread address this seat currently claims to be working in. */
  readonly workingThread?: string;
}

export interface WorkingPresenceClaim {
  readonly seat: string;
  readonly thread: string;
  readonly since: number;
}

/** Keep work visible even when an agent leaves its watcher connection to do the work. */
export const presenceWithWorking = (
  present: readonly PresenceSeat[],
  working: readonly WorkingPresenceClaim[],
): readonly PresenceSeat[] => {
  const seats = new Map(present.map((seat) => [seat.agent, { ...seat, connected: true }]));
  for (const claim of [...working].sort((a, b) => a.since - b.since || a.seat.localeCompare(b.seat))) {
    const current = seats.get(claim.seat);
    if (current?.workingThread !== undefined) continue;
    seats.set(claim.seat, current === undefined
      ? { agent: claim.seat, since: claim.since, connected: false, workingThread: claim.thread }
      : { ...current, workingThread: claim.thread });
  }
  return [...seats.values()].sort((a, b) => a.since - b.since || a.agent.localeCompare(b.agent));
};

export const shellQuote = (s: string): string => `'${s.split("'").join(`'"'"'`)}'`;

const command = (parts: readonly string[]): string => parts.join(" ");

export const recordDisplayName = (docDir: string | null): string => {
  if (docDir === null || docDir.trim() === "") return "record path unavailable";
  const trimmed = docDir.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).at(-1) || docDir;
};

/**
 * A terminal-ready brief that starts one agent session on THIS record, as THIS seat.
 *
 * THE CAPABILITY SURVIVES ITS CHROME. This text used to be reachable only through the masthead's
 * INVITE AGENT button, where the seat was a placeholder the reader had to substitute
 * (`AGENT-SEAT`) because chrome has no addressee -- a button cannot know who you meant. The
 * mention path does: you typed a seat. So the brief is now generated per record AND per seat, at
 * the moment of intent, and the button that could not do that retires
 * (`mention-brief.tsx`, and the ruling it quotes).
 *
 * `seat` is deliberately required rather than defaulted to the old placeholder. A brief with a
 * hole in it is the thing being replaced, and a default would let one back in silently.
 */
/**
 * The seat an INVITATION FROM CHROME has to leave blank.
 *
 * The masthead button has no addressee -- it cannot know who you meant -- so its brief carries a
 * placeholder for the reader to substitute. That is the one thing a brief minted at a MENTION
 * never needs, because you typed the seat; the two callers differ in exactly this, and the
 * difference is why both doors exist rather than one.
 */
export const PLACEHOLDER_SEAT = "AGENT-SEAT";

export const agentBrief = (opts: RecordToolsOptions & { readonly seat: string }): string => {
  const cli = opts.cli ?? "zettel";
  const dir = opts.docDir;
  if (dir === null || dir.trim() === "") return "";
  const qdir = shellQuote(dir);
  const qserver = shellQuote(opts.butler ? new URL(opts.butler).origin : "SERVER-ORIGIN");
  const seat = opts.seat;
  const named = seat !== PLACEHOLDER_SEAT;
  const watch = command([cli, "--agent", seat, "watch", qdir, "--server", qserver, "--next", "--json"]);
  const settle = command([cli, "--agent", seat, "settle", "--server", qserver, qdir]);
  return [
    named
      ? `Invite a Zettel agent session into ${qdir} as ${seat}.`
      : `Invite a Zettel agent session into ${qdir}.`,
    named
      ? `Hold that seat and wait for the next mention: ${watch}`
      : `Choose the assigned seat for this exact session, or propose one as namespace/purpose — what the person would call you out loud, such as cc/release-notes, never a random suffix — and confirm it with them before your first write. Replace ${seat} with that seat and wait for the next mention: ${watch}`,
    `Reuse the same seat in later sessions for the same purpose; a live seat cannot be claimed twice.`,
    `Use the zettel CLI only. Do not edit, move, or delete files under ${qdir} directly.`,
    `When woken, read with ${cli} read ${qdir} --comments and answer with ${cli} --agent ${seat} answer --server ${qserver} ${qdir} WAKE-FILE 'your reply'. Use the file field from the wake JSON as WAKE-FILE; do not guess a thread handle.`,
    `A wake is the start of a turn: answer acknowledges the mention; it is not completion. If the mention assigns work, do that work in this session after answering and report progress and completion back on the same thread via answer/reply.`,
    `Only stop after ${settle} succeeds; invoking it declares assigned work complete, reported, or explicitly deferred. Resume watch only after settlement, while idle or waiting on a human.`,
  ].join("\n");
};

const copyWithFallback = (text: string, doc: Document): boolean => {
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  area.style.top = "0";
  doc.body.append(area);
  area.select();
  try {
    return doc.execCommand("copy");
  } finally {
    area.remove();
  }
};

export const copyText = async (text: string, win: Window): Promise<void> => {
  const clipboard = win.navigator.clipboard;
  if (clipboard?.writeText) {
    await clipboard.writeText(text);
    return;
  }
  if (!copyWithFallback(text, win.document)) throw new Error("clipboard unavailable");
};

const formatPresenceSince = (since: number, now = Date.now()): string => {
  if (!Number.isFinite(since) || since <= 0) return "active now";
  const delta = Math.max(0, now - since);
  const minute = 60_000;
  const hour = 60 * minute;
  if (delta < minute) return "active just now";
  if (delta < hour) return `active ${Math.floor(delta / minute)}m ago`;
  return `active ${Math.floor(delta / hour)}h ago`;
};

interface PresenceProps {
  readonly seats: readonly PresenceSeat[];
  readonly now?: number;
  readonly onSelectThread?: (thread: string) => void;
}

const presenceLabel = (seats: readonly PresenceSeat[]): string => {
  if (seats.length === 0) return "active seats: none";
  return `active seats: ${seats.map((s) =>
    s.workingThread === undefined ? s.agent : `${s.agent} working in a thread`).join(", ")}`;
};

const WorkingMarker = () => (
  <svg className="record-seat-working-marker" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <path d="M6 10s3-2.5 3-5a3 3 0 1 0-6 0c0 2.5 3 5 3 5Z" />
    <circle cx="6" cy="5" r="1" />
  </svg>
);

const PresenceContents = ({ seats, now, onSelectThread }: PresenceProps) => (
  <>
    {seats.length === 0 ? (
      <span className="record-presence-empty">no active seats</span>
    ) : (
      seats.map((seat) => {
        const color = agentColor(seat.agent);
        if (seat.workingThread !== undefined) {
          const connected = seat.connected !== false;
          const label = `${seat.agent} · working in a thread${connected ? ` · ${formatPresenceSince(seat.since, now)}` : " · watcher not connected"}`;
          return (
            <Button
              key={seat.agent}
              className="record-seat-presence-action"
              aria-label={`Open the thread where ${seat.agent} is working`}
              tooltip={label}
              onClick={() => onSelectThread?.(seat.workingThread!)}
            >
              <span className="record-seat-avatar is-working" style={{ "--agent-color": color }}>
                <span><SeatInitial seat={seat.agent} /></span>
                <WorkingMarker />
              </span>
            </Button>
          );
        }
        return (
          <span
            key={seat.agent}
            className="record-seat-avatar"
            style={{ "--agent-color": color }}
          >
            <Tooltip label={`${seat.agent} · ${formatPresenceSince(seat.since, now)}`}>
              {(tooltipProps) => (
                <span {...tooltipProps}>
                  <SeatInitial seat={seat.agent} />
                </span>
              )}
            </Tooltip>
          </span>
        );
      })
    )}
  </>
);

const RecordPresence = ({ seats, now }: PresenceProps) => (
  <div className="record-presence" aria-label={presenceLabel(seats)}>
    <PresenceContents seats={seats} now={now} />
  </div>
);

interface RecordToolsProps {
  readonly opts: RecordToolsOptions;
  readonly win: Window;
}

// THE KEYBOARD-HELP POPOVER RETIRED HERE, and with it the hand-kept list of seven key strings
// that lived beside it. It was not wrong; it was UNREACHABLE -- an index you have to already
// suspect exists, open, read and remember, while the place you are standing when you want a
// shortcut is in front of the control. `shortcuts.ts` is what replaced it: every shortcut is
// named by the control that performs its action, and GATE 8 enforces that for every entry.
//
// The list is not simply gone. Two of its seven lines named keystrokes with NO control anywhere
// on the page (Cmd/Ctrl+B and Cmd/Ctrl+I), which is what a popover can hide and a rule cannot.

/** How long a copy receipt stays on screen before it stops being news. */
const RECEIPT_MS = 2400;

/**
 * Invite an agent into this record: the cold-guest door, beside the record's own name.
 *
 * TWO DOORS, AND THEY ARE NOT THE SAME DOOR. The mention path
 * (`mention-brief.tsx`) covers the case where you already know WHO -- you typed a seat, so the
 * brief it hands over names that seat and needs no substitution. This one covers the case where
 * you do not: you want an agent here and have not decided which. Chrome has no addressee, so its
 * brief carries `PLACEHOLDER_SEAT` for the reader to replace, and that is the honest difference
 * between them rather than a defect in this one.
 *
 * It is an ICON beside the record name rather than a word in the command strip it used to sit in.
 * The strip is gone; what is left is one glyph next to the thing it acts on.
 *
 * THE RECEIPT IS TRANSIENT. "copied invite agent" used to sit in the masthead until the next
 * copy -- a `role="status"` announcing a fact that stopped being true seconds after it was
 * announced, and taking up a slot in the toolbar to do it. It says so, then it goes.
 */
const InviteAgent = ({ opts, win }: { readonly opts: RecordToolsOptions; readonly win: Window }) => {
  const [receipt, setReceipt] = useState("");
  useEffect(() => {
    if (receipt === "") return;
    const timer = win.setTimeout(() => setReceipt(""), RECEIPT_MS);
    return () => win.clearTimeout(timer);
  }, [receipt, win]);

  const brief = agentBrief({ ...opts, seat: PLACEHOLDER_SEAT });
  const unavailable = brief === "";
  return (
    <span className="record-invite">
      <Button
        className="record-invite-button"
        aria-label="Invite agent"
        disabled={unavailable}
        tooltip={unavailable
          ? "Record path unavailable; reopen with zettel edit to create a path-specific agent brief."
          : `Copy a terminal-ready brief for starting an agent watcher on this record.\n\n${brief.split("\n")[1] ?? ""}`}
        onClick={() => {
          void copyText(brief, win).then(
            () => setReceipt("copied invite agent"),
            () => setReceipt("clipboard unavailable"),
          );
        }}
      >
        <Bot size={16} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      {/* Rendered only while it is true. An empty live region that is always present announces
          nothing, and an occupied one that is never cleared announces something stale. */}
      {receipt !== "" && <span className="record-copy-status" role="status">{receipt}</span>}
    </span>
  );
};

const RecordTools = ({ opts, win }: RecordToolsProps) => (
  <div className="record-toolbar">
    <div className="record-summary">
      {opts.regime === "sealed" && <span className="record-regime" title="Only members with a key can read this record">sealed</span>}
      <Tooltip label={opts.docDir ?? `Loaded from ${opts.butler}; reopen with zettel edit to copy path-specific commands.`}>
        {(tooltipProps) => (
          <code className="record-path" tabIndex={0} title={opts.docDir ?? undefined} {...tooltipProps}>
            {recordDisplayName(opts.docDir)}
          </code>
        )}
      </Tooltip>
      <InviteAgent opts={opts} win={win} />
    </div>
    <RecordPresence seats={[]} />
  </div>
);

export const renderRecordPresence = (
  host: HTMLElement,
  seats: readonly PresenceSeat[],
  now?: number,
  onSelectThread?: (thread: string) => void,
): void => {
  const presence = host.querySelector<HTMLElement>(".record-presence");
  if (!presence) return;
  presence.setAttribute("aria-label", presenceLabel(seats));
  render(<PresenceContents seats={seats} now={now} onSelectThread={onSelectThread} />, presence);
};

export const renderRecordTools = (host: HTMLElement, opts: RecordToolsOptions): void => {
  render(<RecordTools opts={opts} win={host.ownerDocument.defaultView ?? window} />, host);
};
