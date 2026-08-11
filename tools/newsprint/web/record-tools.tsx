/** @jsxImportSource preact */
import { agentColor } from "@zettel/marginalia";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { initialOf } from "./mention-menu.ts";
import { Button, Tooltip } from "./ui.tsx";

export interface RecordCommand {
  readonly label: string;
  readonly command: string;
  readonly copyText: string;
  readonly tooltip: string;
  readonly disabled?: boolean;
}

export interface RecordToolsOptions {
  readonly docDir: string | null;
  readonly butler: string;
  readonly cli?: string;
}

export interface PresenceSeat {
  readonly agent: string;
  readonly since: number;
}

export const shellQuote = (s: string): string => `'${s.split("'").join(`'"'"'`)}'`;

const command = (parts: readonly string[]): string => parts.join(" ");

export const recordDisplayName = (docDir: string | null): string => {
  if (docDir === null || docDir.trim() === "") return "record path unavailable";
  const trimmed = docDir.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).at(-1) || docDir;
};

export const recordCommands = (opts: RecordToolsOptions): readonly RecordCommand[] => {
  const cli = opts.cli ?? "zettel";
  const agentSeat = "AGENT-SEAT";
  const dir = opts.docDir;
  if (dir === null || dir.trim() === "") {
    return [{
      label: "Invite agent",
      command: "",
      copyText: "",
      tooltip: "Record path unavailable; reopen with zettel edit to create a path-specific agent brief.",
      disabled: true,
    }];
  }
  const qdir = shellQuote(dir);
  const qbutler = shellQuote(opts.butler || "BUTLER-URL");
  const watch = command([cli, "--agent", agentSeat, "watch", qdir, "--butler", qbutler, "--next", "--json"]);
  const tooltip = "Copy a terminal-ready brief for starting an agent watcher on this record.";
  const brief = [
    `Invite a Zettel agent session into ${qdir}.`,
    `Choose the assigned seat for this exact session, or mint a fresh one under the agent's namespace such as agent/session-7f3a. Replace ${agentSeat} with that seat and wait for the next mention: ${watch}`,
    `Reuse an existing seat only when explicitly resuming that same session; a live seat cannot be claimed twice.`,
    `Use the zettel CLI only. Do not edit, move, or delete files under ${qdir} directly.`,
    `When woken, read with ${cli} read ${qdir} --comments and answer with ${cli} --agent ${agentSeat} answer --butler ${qbutler} ${qdir} WAKE-FILE 'your reply'. Use the file field from the wake JSON as WAKE-FILE; do not guess a thread handle.`,
    `A wake is the start of a turn: answer acknowledges the mention; it is not completion. If the mention assigns work, do that work in this session after answering, report progress and completion back on the same thread via answer/reply, and resume watch only when idle or waiting on a human.`,
  ].join("\n");

  return [
    { label: "Invite agent", command: watch, copyText: brief, tooltip },
  ];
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
}

const presenceLabel = (seats: readonly PresenceSeat[]): string =>
  seats.length === 0 ? "active seats: none" : `active seats: ${seats.map((s) => s.agent).join(", ")}`;

const PresenceContents = ({ seats, now }: PresenceProps) => (
  <>
    {seats.length === 0 ? (
      <span className="record-presence-empty">no active seats</span>
    ) : (
      seats.map((seat) => {
        const color = agentColor(seat.agent);
        return (
          <span
            key={seat.agent}
            className="record-seat-avatar"
            style={{ borderColor: color, color }}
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
  readonly win: Window;
}

const SHORTCUTS: readonly { readonly keys: string; readonly action: string }[] = [
  { keys: "F6 / Shift+F6", action: "next / previous app region or embedded control" },
  { keys: "Alt+F10", action: "focus tools for selected text" },
  { keys: "Cmd/Ctrl+Shift+M", action: "comment on selected document text" },
  { keys: "Cmd/Ctrl+Enter", action: "send a reply or save an edit" },
  { keys: "Cmd/Ctrl+B / I / K / E", action: "bold, italic, link, or inline code" },
  { keys: "Cmd/Ctrl+Alt+0–3", action: "paragraph or heading level" },
  { keys: "Escape", action: "close the active menu or thread" },
];

const KeyboardHelp = () => {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panelId = "newsprint-keyboard-shortcuts";

  useEffect(() => {
    if (!open || root.current === null) return;
    const doc = root.current.ownerDocument;
    const onPointerDown = (event: Event): void => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      // Capture makes this the innermost open layer. Preventing default tells the pane's later
      // document listener not to close the thread underneath the shortcut card as well.
      event.preventDefault();
      setOpen(false);
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div
      className="record-command keyboard-help"
      ref={root}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (open && (!(next instanceof Node) || !event.currentTarget.contains(next))) setOpen(false);
      }}
    >
      <Button
        className="keyboard-help-trigger"
        aria-label="Keyboard shortcuts"
        aria-expanded={open}
        aria-controls={panelId}
        tooltip="Keyboard shortcuts"
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">⌨</span>
      </Button>
      {open && (
        <div id={panelId} className="keyboard-help-popover" role="dialog" aria-label="Keyboard shortcuts">
          <h2>Keyboard shortcuts</h2>
          <dl>
            {SHORTCUTS.map(({ keys, action }) => (
              <div key={keys}>
                <dt><kbd>{keys}</kbd></dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
          <p>Within a region, use Tab normally. In the document, Tab keeps its editing meaning: list depth.</p>
        </div>
      )}
    </div>
  );
};

const RecordTools = ({ opts, win }: RecordToolsProps) => (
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
    <div className="record-commands">
      {recordCommands(opts).map((item) => (
        <div className="record-command" key={item.label}>
          <Button
            aria-label={item.label}
            disabled={item.disabled}
            tooltip={item.command === "" ? item.tooltip : `${item.tooltip}\n\n${item.command}`}
            onClick={(event) => {
              const status = (event.currentTarget as HTMLElement)
                .closest(".record-toolbar")
                ?.querySelector<HTMLElement>(".record-copy-status");
              void copyText(item.copyText, win).then(
                () => { if (status) status.textContent = `copied ${item.label.toLowerCase()}`; },
                () => { if (status) status.textContent = "clipboard unavailable"; },
              );
            }}
          >
            {item.label}
          </Button>
        </div>
      ))}
      <KeyboardHelp />
      <span className="record-copy-status" role="status" />
    </div>
  </div>
);

export const renderRecordPresence = (host: HTMLElement, seats: readonly PresenceSeat[], now?: number): void => {
  const presence = host.querySelector<HTMLElement>(".record-presence");
  if (!presence) return;
  presence.setAttribute("aria-label", presenceLabel(seats));
  render(<PresenceContents seats={seats} now={now} />, presence);
};

export const renderRecordTools = (host: HTMLElement, opts: RecordToolsOptions): void => {
  render(<RecordTools opts={opts} win={host.ownerDocument.defaultView ?? window} />, host);
};
