// Interactive Zettel showcase playground:
//   - Two collaborative editors (Alice & Bob) over `@zettel/sync`'s `createRoom` with live
//     presence cursors, offline/reconnect toggle, and on-demand snapshot compaction.
//   - Floating selection toolbar (`editor.selectionRect()`), `/` slash-command menu, and
//     contextual `@zettel/island-table` controls + Tab/Shift-Tab cell navigation.
//   - Live CRDT & wire-frame inspector (Wire Frames / Markdown / HTML / Canonical CRDT JSON).
import {
  deleteText, fromHtml, landPaste, markAt, serialize, toHtml, toggleMark,
  type Editor, type PositionId, type Vocabulary,
} from "@zettel/editor";
import {
  blocks, kit, marks, setBlockType, toggleList, toggleTodoList, toMarkdown, wrapInDetails,
} from "@zettel/kit";
import {
  addColumnAfter, addRowAfter, attachTableNavigation, createTableRuns, deleteCurrentColumn,
  deleteCurrentRow, table as tableView, tableContext, toggleHeaderRow,
} from "@zettel/island-table";
import { figure } from "@zettel/island-figure";
import {
  callout, calloutMd, createCalloutEditor, highlight, highlightDef, highlightMd, toggleCallout, toggleHighlight,
} from "@zettel/outsider-probe";
import {
  connect, createPresence, createRoom, isPresenceMessage, mountPresenceOverlay,
} from "@zettel/sync";

const views = [...kit.views, tableView, figure, callout, highlight];
const vocabulary: Vocabulary = { ...kit, views };

const seedDoc = fromHtml([
  "<h1>Welcome to Zettel</h1>",
  "<p>Select any text for the <strong>floating toolbar</strong>, type <code>/</code> for commands, or take <em>Bob</em> offline and edit both panes concurrently.</p>",
  "<ul><li><input type='checkbox' checked><p>Model-authoritative CRDT sequence + incremental projection</p></li><li><input type='checkbox'><p>Try <code>Tab</code> inside the table below to jump cells or append rows</p></li></ul>",
  "<table><tr><th>Feature</th><th>Status</th></tr><tr><td>CRDT Sync + Presence</td><td>Built-in (~79 kB gzip)</td></tr><tr><td>100k-char typing p50</td><td>~1.0 ms</td></tr></table>",
  "<aside class='callout' data-tone='info'>Architecture note<p>Every position has a permanent peer+counter ID. Open the CRDT Inspector below to watch wire frames live.</p></aside>",
].join(""), vocabulary);

const room = createRoom({
  snapshot: { seq: 0, doc: serialize(seedDoc) },
  deliver: queueMicrotask,
});

interface WireEntry {
  readonly dir: "tx" | "presence";
  readonly peer: string;
  readonly summary: string;
}

const wireLog: WireEntry[] = [];
const pushWire = (dir: "tx" | "presence", peer: string, raw: string): void => {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const summary = dir === "presence"
    ? `[presence] ${peer}: ${JSON.stringify(parsed["presence"])}`
    : `[tx #${String(parsed["seq"] ?? "pending")}] ${peer} (${raw.length} B)`;
  wireLog.unshift({ dir, peer, summary });
  if (wireLog.length > 40) wireLog.length = 40;
};

interface Side {
  readonly id: "a" | "b";
  readonly name: string;
  readonly color: string;
  readonly cls: string;
  readonly pane: HTMLElement;
  readonly editorEl: HTMLElement;
  readonly tableBar: HTMLElement;
  readonly editor: Editor;
  readonly setOnline: (on: boolean) => void;
}

const peerConfig = [
  { id: "a" as const, name: "Alice", color: "#e11d48", cls: "z-remote-selection-a", paneId: "pane-a" },
  { id: "b" as const, name: "Bob", color: "#2563eb", cls: "z-remote-selection-b", paneId: "pane-b" },
];

let activeSide: Side | null = null;
const sides: Side[] = [];

const syncBadge = document.getElementById("sync-badge")!;
const relayStats = document.getElementById("relay-stats")!;
const crdtStats = document.getElementById("crdt-stats")!;
const wireCount = document.getElementById("wire-count")!;
const inspectorEl = document.getElementById("inspector")!;
const inspectorBody = document.getElementById("inspector-body")!;
let inspectorTab: "wire" | "markdown" | "html" | "crdt" = "wire";

const refreshInspector = (): void => {
  if (sides.length < 2) return;
  const [a, b] = sides as [Side, Side];
  const bytesA = serialize(a.editor.doc);
  const same = bytesA === serialize(b.editor.doc);
  syncBadge.dataset["same"] = String(same);
  syncBadge.textContent = same ? "In sync" : "Diverged (offline)";
  relayStats.textContent = `seq: ${room.seq} · base: ${room.baseSeq} · tail: ${room.log.length}`;

  let liveRuns = 0;
  let tombstones = 0;
  for (const r of a.editor.doc.store.runs()) {
    if (r.deleted) tombstones++;
    else liveRuns++;
  }
  crdtStats.textContent = `live runs: ${liveRuns} · tombstones: ${tombstones}`;
  wireCount.textContent = `${wireLog.length} recent frames`;

  if (inspectorEl.hidden) return;
  if (inspectorTab === "wire") {
    inspectorBody.textContent = wireLog.length === 0
      ? "Type, select text, or toggle offline mode to see live CRDT & presence frames..."
      : wireLog.map((w) => w.summary).join("\n");
  } else if (inspectorTab === "markdown") {
    inspectorBody.textContent = toMarkdown(a.editor.doc, {
      schema: a.editor.schema,
      writers: [calloutMd, highlightMd],
    });
  } else if (inspectorTab === "html") {
    inspectorBody.textContent = toHtml(a.editor.doc, vocabulary);
  } else {
    inspectorBody.textContent = JSON.stringify(JSON.parse(bytesA), null, 2).slice(0, 6000);
  }
};

// --- Mount both editors with presence + table navigation ---
for (const cfg of peerConfig) {
  const pane = document.getElementById(cfg.paneId)!;
  const editorEl = pane.querySelector<HTMLElement>(".editor")!;
  const wrapEl = pane.querySelector<HTMLElement>(".editor-wrap")!;
  const tableBar = pane.querySelector<HTMLElement>(".table-bar")!;
  const editor = createCalloutEditor({ peer: cfg.id, doc: seedDoc, views }).mount(editorEl);
  attachTableNavigation(editor, editorEl);

  let isOnline = true;
  let conn = room.connect((msg) => {
    if (isPresenceMessage(msg)) presence.receive(msg);
    else link.receive(msg);
    refreshInspector();
  });
  const send = (msg: string): void => {
    if (!isOnline) return;
    pushWire(isPresenceMessage(msg) ? "presence" : "tx", cfg.name, msg);
    conn.receive(msg);
    refreshInspector();
  };
  const link = connect(editor, { send });
  const presence = createPresence(editor, {
    user: { name: cfg.name, color: cfg.color, cls: cfg.cls },
    send,
    selectionClass: (p) => p.user.cls,
  });
  mountPresenceOverlay(presence, wrapEl);

  // Contextual table action bar when caret is inside a table cell.
  const tableActions: [string, () => void][] = [
    ["+ Row", () => { addRowAfter(editor); }],
    ["- Row", () => { deleteCurrentRow(editor); }],
    ["+ Col", () => { addColumnAfter(editor); }],
    ["- Col", () => { deleteCurrentColumn(editor); }],
    ["Toggle Header", () => { toggleHeaderRow(editor); }],
  ];
  for (const [label, run] of tableActions) {
    const btn = tableBar.appendChild(document.createElement("button"));
    btn.type = "button";
    btn.textContent = label;
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", () => { run(); refreshInspector(); });
  }

  const side: Side = {
    id: cfg.id,
    name: cfg.name,
    color: cfg.color,
    cls: cfg.cls,
    pane,
    editorEl,
    tableBar,
    editor,
    setOnline: (on) => {
      isOnline = on;
      conn.close();
      if (on) {
        conn = room.connect((msg) => {
          if (isPresenceMessage(msg)) presence.receive(msg);
          else link.receive(msg);
          refreshInspector();
        });
        link.reconnect(send);
        presence.broadcast();
      }
      refreshInspector();
    },
  };
  sides.push(side);

  editorEl.addEventListener("focusin", () => { activeSide = side; });
  const toggle = pane.querySelector<HTMLInputElement>(".online-toggle")!;
  toggle.addEventListener("change", () => side.setOnline(toggle.checked));

  editor.subscribe(() => {
    refreshTableBar(side);
    refreshFloatingToolbar();
    refreshSlashMenu();
    refreshInspector();
  });
  editor.onSelectionChange(() => {
    if (editor.state !== undefined) activeSide = side;
    refreshTableBar(side);
    refreshFloatingToolbar();
    refreshSlashMenu();
  });
}

const refreshTableBar = (side: Side): void => {
  const ctx = tableContext(side.editor);
  side.tableBar.dataset["visible"] = String(ctx !== null);
};

// --- Floating Selection Toolbar ---
const toolbarEl = document.getElementById("floating-toolbar")!;
let toolbarDismissedKey: string | null = null;
const toolbarButtons: { btn: HTMLButtonElement; active: (e: Editor) => boolean }[] = [];

const toolItems: [string, (e: Editor) => void, (e: Editor) => boolean][] = [
  ["B", (e) => { e.run(toggleMark(marks.bold)); }, (e) => e.state !== undefined && markAt(e.state, marks.bold) === true],
  ["I", (e) => { e.run(toggleMark(marks.italic)); }, (e) => e.state !== undefined && markAt(e.state, marks.italic) === true],
  ["S", (e) => { e.run(toggleMark(marks.strikethrough)); }, (e) => e.state !== undefined && markAt(e.state, marks.strikethrough) === true],
  ["Code", (e) => { e.run(toggleMark(marks.code)); }, (e) => e.state !== undefined && markAt(e.state, marks.code) === true],
  ["Mark", (e) => { e.run(toggleHighlight()); }, (e) => e.state !== undefined && markAt(e.state, highlightDef) !== undefined],
];

toolbarEl.addEventListener("mousedown", (e) => e.preventDefault());
for (const [label, run, active] of toolItems) {
  const btn = toolbarEl.appendChild(document.createElement("button"));
  btn.type = "button";
  btn.textContent = label;
  btn.addEventListener("click", () => {
    if (activeSide === null) return;
    run(activeSide.editor);
    refreshFloatingToolbar();
  });
  toolbarButtons.push({ btn, active });
}

const refreshFloatingToolbar = (): void => {
  const side = activeSide;
  if (side === null) { toolbarEl.dataset["open"] = "false"; return; }
  const sel = side.editor.selectionOffsets();
  if (sel === null || sel.from === sel.to) {
    toolbarDismissedKey = null;
    toolbarEl.dataset["open"] = "false";
    return;
  }
  const key = `${side.id}:${sel.from}:${sel.to}`;
  const rect = side.editor.selectionRect();
  if (rect === null || toolbarDismissedKey === key) {
    toolbarEl.dataset["open"] = "false";
    return;
  }
  toolbarEl.dataset["open"] = "true";
  toolbarEl.style.left = `${rect.left + rect.width / 2}px`;
  toolbarEl.style.top = `${Math.max(44, rect.top - 8)}px`;
  for (const { btn, active } of toolbarButtons) {
    btn.setAttribute("aria-pressed", String(active(side.editor)));
  }
};

// --- `/` Slash Command Menu ---
interface SlashItem {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly keywords: readonly string[];
  readonly run: (e: Editor) => void;
}

const slashItems: readonly SlashItem[] = [
  { id: "h1", label: "Heading 1", hint: "# ", keywords: ["h1", "title"], run: (e) => { e.run(setBlockType(blocks.heading)); } },
  { id: "h2", label: "Heading 2", hint: "## ", keywords: ["h2", "subtitle"], run: (e) => { e.run(setBlockType(blocks["heading-2"])); } },
  { id: "quote", label: "Blockquote", hint: "> ", keywords: ["quote"], run: (e) => { e.run(setBlockType(blocks.blockquote)); } },
  { id: "list", label: "Bullet List", hint: "- ", keywords: ["ul", "bullet"], run: (e) => { e.run(toggleList); } },
  { id: "todo", label: "Todo List", hint: "[]", keywords: ["task", "check"], run: (e) => { e.run(toggleTodoList); } },
  { id: "callout", label: "Callout", hint: "note", keywords: ["alert", "aside"], run: (e) => { e.run(toggleCallout); } },
  { id: "details", label: "Details Toggle", hint: "fold", keywords: ["collapse", "summary"], run: (e) => { e.run(wrapInDetails); } },
  {
    id: "table",
    label: "Table (2×2)",
    hint: "grid",
    keywords: ["grid", "rows"],
    run: (e) => {
      e.run((state) => landPaste(state, true, (alloc) => ({
        marks: [],
        content: createTableRuns(alloc, 2, 2),
      })));
    },
  },
];

const slashEl = document.getElementById("slash-menu")!;
slashEl.addEventListener("mousedown", (e) => e.preventDefault());

interface SlashState {
  readonly side: Side;
  readonly block: PositionId;
  readonly start: number;
  readonly end: number;
  readonly query: string;
  readonly key: string;
}

let currentSlash: SlashState | null = null;
let slashFiltered: SlashItem[] = [];
let slashActiveIndex = 0;
let slashDismissedKey: string | null = null;

const executeSlash = (item: SlashItem): void => {
  if (currentSlash === null) return;
  const { side, block, start, end } = currentSlash;
  side.editor.run((s) => {
    const blk = s.block(block);
    return blk === undefined ? null : deleteText(s, blk, start, end);
  });
  item.run(side.editor);
  currentSlash = null;
  slashEl.dataset["open"] = "false";
};

const renderSlashMenu = (rect: { left: number; bottom: number }): void => {
  slashEl.replaceChildren();
  slashEl.dataset["open"] = "true";
  slashEl.style.left = `${rect.left}px`;
  slashEl.style.top = `${rect.bottom + 6}px`;
  slashFiltered.forEach((item, idx) => {
    const btn = slashEl.appendChild(document.createElement("button"));
    btn.type = "button";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(idx === slashActiveIndex));
    btn.innerHTML = `<span>${item.label}</span><small>${item.hint}</small>`;
    btn.addEventListener("mouseenter", () => { slashActiveIndex = idx; renderSlashMenu(rect); });
    btn.addEventListener("click", () => executeSlash(item));
  });
};

const refreshSlashMenu = (): void => {
  const side = activeSide;
  const st = side?.editor.state;
  if (side === null || st === undefined || st.selection.kind !== "cursor") {
    currentSlash = null;
    slashDismissedKey = null;
    slashEl.dataset["open"] = "false";
    return;
  }
  const { block, offset } = st.selection;
  const before = block.text.slice(0, offset);
  const idx = before.lastIndexOf("/");
  if (idx === -1 || (idx > 0 && !/\s/.test(before[idx - 1]!))) {
    currentSlash = null;
    slashDismissedKey = null;
    slashEl.dataset["open"] = "false";
    return;
  }
  const query = before.slice(idx + 1);
  if (/\s/.test(query)) {
    currentSlash = null;
    slashEl.dataset["open"] = "false";
    return;
  }
  const key = `${side.id}:${block.id.peer}:${block.id.counter}:${idx}`;
  if (slashDismissedKey === key) {
    slashEl.dataset["open"] = "false";
    return;
  }
  const q = query.toLowerCase();
  slashFiltered = slashItems.filter(
    (it) => q.length === 0 || it.label.toLowerCase().includes(q) || it.keywords.some((kw) => kw.includes(q)),
  );
  if (slashFiltered.length === 0) {
    currentSlash = null;
    slashEl.dataset["open"] = "false";
    return;
  }
  const rect = side.editor.selectionRect();
  if (rect === null) { slashEl.dataset["open"] = "false"; return; }
  if (currentSlash?.query !== query || currentSlash?.key !== key) slashActiveIndex = 0;
  currentSlash = { side, block: block.id, start: idx, end: offset, query, key };
  renderSlashMenu(rect);
};

document.addEventListener("keydown", (e) => {
  if (currentSlash !== null && slashFiltered.length > 0) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      slashActiveIndex = (slashActiveIndex + 1) % slashFiltered.length;
      const rect = currentSlash.side.editor.selectionRect();
      if (rect) renderSlashMenu(rect);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      slashActiveIndex = (slashActiveIndex - 1 + slashFiltered.length) % slashFiltered.length;
      const rect = currentSlash.side.editor.selectionRect();
      if (rect) renderSlashMenu(rect);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      executeSlash(slashFiltered[slashActiveIndex]!);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      slashDismissedKey = currentSlash.key;
      currentSlash = null;
      slashEl.dataset["open"] = "false";
      return;
    }
  }
  if (e.key === "Escape" && toolbarEl.dataset["open"] === "true" && activeSide !== null) {
    const sel = activeSide.editor.selectionOffsets();
    if (sel) toolbarDismissedKey = `${activeSide.id}:${sel.from}:${sel.to}`;
    toolbarEl.dataset["open"] = "false";
  }
}, true);

// --- Controls Bar & Inspector Tabs ---
document.getElementById("btn-compact")!.addEventListener("click", () => {
  room.compact();
  refreshInspector();
});

const inspectorBtn = document.getElementById("btn-inspector")!;
inspectorBtn.addEventListener("click", () => {
  inspectorEl.hidden = !inspectorEl.hidden;
  inspectorBtn.setAttribute("aria-pressed", String(!inspectorEl.hidden));
  refreshInspector();
});

for (const btn of document.querySelectorAll<HTMLButtonElement>("#inspector-tabs button")) {
  btn.addEventListener("click", () => {
    inspectorTab = btn.dataset["tab"] as typeof inspectorTab;
    for (const other of document.querySelectorAll("#inspector-tabs button")) {
      other.setAttribute("aria-pressed", String(other === btn));
    }
    refreshInspector();
  });
}

refreshInspector();
