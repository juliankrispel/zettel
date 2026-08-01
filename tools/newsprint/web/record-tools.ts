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
  const dir = opts.docDir ?? "RECORD-DIR";
  const qdir = shellQuote(dir);
  const butler = opts.butler ? ["--butler", shellQuote(opts.butler)] : [];
  const read = command([cli, "read", qdir]);
  const comments = command([cli, "read", qdir, "--comments"]);
  const handles = command([cli, "read", qdir, "--handles"]);
  const append = command([cli, "append", qdir, shellQuote("your markdown")]);
  const comment = command([cli, "comment", ...butler, qdir, "BLOCK-HANDLE", shellQuote("your first reply")]);
  const reply = command([cli, "reply", ...butler, qdir, "THREAD-HANDLE", shellQuote("your reply")]);
  const watch = command([cli, "watch", qdir, "--butler", shellQuote(opts.butler)]);
  const brief = [
    `Work on the Zettel record at ${qdir}.`,
    `Use the zettel CLI only; do not edit, move, or delete files under ${qdir} directly.`,
    `Start with: ${read}`,
    `Read threads with: ${comments}`,
    `Find block handles with: ${handles}`,
    `Write only with append/comment/reply, for example: ${reply}`,
  ].join("\n");

  return [
    { label: "Agent brief", command: "copy agent brief", copyText: brief },
    { label: "Read", command: read, copyText: read },
    { label: "Comments", command: comments, copyText: comments },
    { label: "Handles", command: handles, copyText: handles },
    { label: "Append", command: append, copyText: append },
    { label: "Comment", command: comment, copyText: comment },
    { label: "Reply", command: reply, copyText: reply },
    { label: "Watch", command: watch, copyText: watch },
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

  const details = host.ownerDocument.createElement("details");
  details.className = "record-commands";
  const trigger = host.ownerDocument.createElement("summary");
  trigger.textContent = "agent commands";
  details.append(trigger);

  const list = host.ownerDocument.createElement("div");
  list.className = "record-command-list";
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

    const code = host.ownerDocument.createElement("code");
    code.textContent = item.command;
    row.append(button, code);
    list.append(row);
  }

  details.append(list, status);
  host.append(summary, details);
};
