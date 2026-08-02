import { agentColor } from "@zettel/marginalia";
import { initialOf } from "./mention-menu.ts";

export interface RecordCommand {
  readonly label: string;
  readonly command: string;
  readonly copyText: string;
  readonly tooltip: string;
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
  const dir = opts.docDir ?? "RECORD-DIR";
  const qdir = shellQuote(dir);
  const qbutler = shellQuote(opts.butler || "BUTLER-URL");
  const watch = command([cli, "--agent", agentSeat, "watch", qdir, "--butler", qbutler, "--next", "--json"]);
  const tooltip = "Copy a terminal-ready brief for starting an agent watcher on this record.";
  const brief = [
    `Invite a Zettel agent session into ${qdir}.`,
    `Choose an agent seat for this session, replace ${agentSeat} with it, and wait for the next mention: ${watch}`,
    `Use the zettel CLI only. Do not edit, move, or delete files under ${qdir} directly.`,
    `When woken, read with ${cli} read ${qdir} --comments and answer with ${cli} --agent ${agentSeat} answer --butler ${qbutler} ${qdir} WAKE-FILE 'your reply'. Use the file field from the wake JSON as WAKE-FILE; do not guess a thread handle.`,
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

export const renderRecordPresence = (host: HTMLElement, seats: readonly PresenceSeat[], now?: number): void => {
  const presence = host.querySelector<HTMLElement>(".record-presence");
  if (!presence) return;
  presence.textContent = "";
  presence.setAttribute("aria-label", seats.length === 0 ? "active seats: none" : `active seats: ${seats.map((s) => s.agent).join(", ")}`);

  if (seats.length === 0) {
    const empty = host.ownerDocument.createElement("span");
    empty.className = "record-presence-empty";
    empty.textContent = "no active seats";
    presence.append(empty);
    return;
  }

  for (const seat of seats) {
    const avatar = host.ownerDocument.createElement("span");
    avatar.className = "record-seat-avatar";
    avatar.textContent = initialOf(seat.agent);
    avatar.title = `${seat.agent} · ${formatPresenceSince(seat.since, now)}`;
    avatar.style.borderColor = agentColor(seat.agent);
    avatar.style.color = agentColor(seat.agent);
    presence.append(avatar);
  }
};

export const renderRecordTools = (host: HTMLElement, opts: RecordToolsOptions): void => {
  host.textContent = "";

  const toolbar = host.ownerDocument.createElement("div");
  toolbar.className = "record-toolbar";

  const summary = host.ownerDocument.createElement("div");
  summary.className = "record-summary";

  const path = host.ownerDocument.createElement("code");
  path.className = "record-path";
  path.textContent = recordDisplayName(opts.docDir);
  path.title = opts.docDir ?? `Loaded from ${opts.butler}; reopen with zettel edit to copy path-specific commands.`;

  summary.append(path);

  const presence = host.ownerDocument.createElement("div");
  presence.className = "record-presence";
  presence.setAttribute("aria-label", "active seats: none");

  const actions = host.ownerDocument.createElement("div");
  actions.className = "record-commands";
  const status = host.ownerDocument.createElement("span");
  status.className = "record-copy-status";
  status.setAttribute("role", "status");

  for (const item of recordCommands(opts)) {
    const row = host.ownerDocument.createElement("div");
    row.className = "record-command";

    const button = host.ownerDocument.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    button.setAttribute("aria-label", item.tooltip);
    button.addEventListener("click", () => {
      void copyText(item.copyText, host.ownerDocument.defaultView ?? window).then(
        () => { status.textContent = `copied ${item.label.toLowerCase()}`; },
        () => { status.textContent = "clipboard unavailable"; },
      );
    });
    button.title = `${item.tooltip}\n\n${item.command}`;

    row.append(button);
    actions.append(row);
  }

  actions.append(status);
  toolbar.append(summary, presence, actions);
  host.append(toolbar);
};
