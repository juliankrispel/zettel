/** @jsxImportSource preact */
import { agentColor } from "@zettel/marginalia";
import { render } from "preact";
import { initialOf } from "./mention-menu.ts";
import { Button, Tooltip } from "./ui.tsx";

export interface RecordToolsOptions {
  readonly docDir: string | null;
  readonly butler: string;
  readonly cli?: string;
}

export interface PresenceSeat {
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
export const agentBrief = (opts: RecordToolsOptions & { readonly seat: string }): string => {
  const cli = opts.cli ?? "zettel";
  const dir = opts.docDir;
  if (dir === null || dir.trim() === "") return "";
  const qdir = shellQuote(dir);
  const qbutler = shellQuote(opts.butler || "BUTLER-URL");
  const seat = opts.seat;
  const watch = command([cli, "--agent", seat, "watch", qdir, "--butler", qbutler, "--next", "--json"]);
  return [
    `Invite a Zettel agent session into ${qdir} as ${seat}.`,
    `Hold that seat and wait for the next mention: ${watch}`,
    `Reuse an existing seat only when explicitly resuming that same session; a live seat cannot be claimed twice.`,
    `Use the zettel CLI only. Do not edit, move, or delete files under ${qdir} directly.`,
    `When woken, read with ${cli} read ${qdir} --comments and answer with ${cli} --agent ${seat} answer --butler ${qbutler} ${qdir} WAKE-FILE 'your reply'. Use the file field from the wake JSON as WAKE-FILE; do not guess a thread handle.`,
    `A wake is the start of a turn: answer acknowledges the mention; it is not completion. If the mention assigns work, do that work in this session after answering, report progress and completion back on the same thread via answer/reply, and resume watch only when idle or waiting on a human.`,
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
                <span>{initialOf(seat.agent)}</span>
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
                  {initialOf(seat.agent)}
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
}

// THE KEYBOARD-HELP POPOVER RETIRED HERE, and with it the hand-kept list of seven key strings
// that lived beside it. It was not wrong; it was UNREACHABLE -- an index you have to already
// suspect exists, open, read and remember, while the place you are standing when you want a
// shortcut is in front of the control. `shortcuts.ts` is what replaced it: every shortcut is
// named by the control that performs its action, and GATE 8 enforces that for every entry.
//
// The list is not simply gone. Two of its seven lines named keystrokes with NO control anywhere
// on the page (Cmd/Ctrl+B and Cmd/Ctrl+I), which is what a popover can hide and a rule cannot.

const RecordTools = ({ opts }: RecordToolsProps) => (
  <div className="record-toolbar">
    <div className="record-summary">
      <Tooltip label={opts.docDir ?? `Loaded from ${opts.butler}; reopen with zettel edit to copy path-specific commands.`}>
        {(tooltipProps) => (
          <code className="record-path" tabIndex={0} title={opts.docDir ?? undefined} {...tooltipProps}>
            {recordDisplayName(opts.docDir)}
          </code>
        )}
      </Tooltip>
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
  render(<RecordTools opts={opts} />, host);
};
