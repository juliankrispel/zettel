export interface RecordCommand {
  readonly label: string;
  readonly command: string;
  readonly copyText: string;
}

export interface RecordToolsOptions {
  readonly docDir: string | null;
  readonly butler: string;
  readonly cli?: string;
}

export const shellQuote = (s: string): string => `'${s.split("'").join(`'"'"'`)}'`;

const command = (parts: readonly string[]): string => parts.join(" ");

export const recordCommands = (opts: RecordToolsOptions): readonly RecordCommand[] => {
  const cli = opts.cli ?? "zettel";
  const agentSeat = "AGENT-SEAT";
  const dir = opts.docDir ?? "RECORD-DIR";
  const qdir = shellQuote(dir);
  const qbutler = shellQuote(opts.butler || "BUTLER-URL");
  const watch = command([cli, "--agent", agentSeat, "watch", qdir, "--butler", qbutler, "--next", "--json"]);
  const brief = [
    `Start a Zettel agent session for ${qdir}.`,
    `Choose an agent seat for this session, replace ${agentSeat} with it, and wait for the next mention: ${watch}`,
    `Use the zettel CLI only. Do not edit, move, or delete files under ${qdir} directly.`,
    `When woken, read with ${cli} read ${qdir} --comments and answer with ${cli} --agent ${agentSeat} answer --butler ${qbutler} ${qdir} WAKE-FILE 'your reply'. Use the file field from the wake JSON as WAKE-FILE; do not guess a thread handle.`,
  ].join("\n");

  return [
    { label: "Start agent", command: watch, copyText: brief },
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

export const renderRecordTools = (host: HTMLElement, opts: RecordToolsOptions): void => {
  host.textContent = "";

  const summary = host.ownerDocument.createElement("div");
  summary.className = "record-summary";

  const label = host.ownerDocument.createElement("span");
  label.className = "record-label";
  label.textContent = "Editing";

  const path = host.ownerDocument.createElement("code");
  path.className = "record-path";
  path.textContent = opts.docDir ?? "record path unavailable";
  path.title = opts.docDir ?? `Loaded from ${opts.butler}; reopen with zettel edit to copy path-specific commands.`;

  summary.append(label, path);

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
    button.addEventListener("click", () => {
      void copyText(item.copyText, host.ownerDocument.defaultView ?? window).then(
        () => { status.textContent = `copied ${item.label.toLowerCase()}`; },
        () => { status.textContent = "clipboard unavailable"; },
      );
    });
    button.title = item.command;

    row.append(button);
    actions.append(row);
  }

  actions.append(status);
  host.append(summary, actions);
};
