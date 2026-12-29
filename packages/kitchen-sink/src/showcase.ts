// Interactive Zettel showcase playground:
//   - Two collaborative editors (Alice & Bob) over `@zettel/sync`'s `createRoom` with live
//     presence cursors, offline/reconnect toggle, and on-demand snapshot compaction.
//   - 1-click "Simulate Offline Chaos" concurrent CRDT merge demo, "Dual-Schema Lens" lossless
//     projection demo, and "Load 100k Chars" stress test with a live ms/keystroke latency HUD.
//   - Floating selection toolbar (`editor.selectionRect()`), `/` slash-command menu, and
//     contextual `@zettel/island-table` controls + Tab/Shift-Tab cell navigation.
//   - Live CRDT & wire-frame inspector (Wire Frames / Markdown / HTML / Canonical CRDT JSON).
import {
  createEditor, deleteText, deserialize, fromHtml, landPaste, markAt, serialize, toHtml, toggleMark,
  type Doc, type Editor, type EditorOptions, type PositionId, type Vocabulary,
} from "@zettel/editor";
import {
  blocks, fromMarkdown, kit, marks, setBlockType, toggleList, toggleTodoList, toMarkdown, wrapInDetails,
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
  type Connection, type Link, type Presence, type Room,
} from "@zettel/sync";

const fullViews = [...kit.views, tableView, figure, callout, highlight];
const fullVocabulary: Vocabulary = { ...kit, views: fullViews };

// Restricted schema for the "Dual-Schema Lens" demo: paragraphs, headings, bold, and italic ONLY.
// No callout, no highlight, no details, no tables — yet Zettel preserves every unknown block,
// mark, and island losslessly in the CRDT while Pane B edits the shared document!
const restrictedNames = new Set(["paragraph", "heading", "heading-2", "bold", "italic"]);
const restrictedOptions: EditorOptions = {
  textBlock: kit.textBlock,
  views: kit.views.filter((v) => restrictedNames.has(v.definition.name)),
  keys: kit.keys,
  paste: kit.paste,
};

const makeWelcomeDoc = (): Doc => fromHtml([
  "<h1>Welcome to Zettel</h1>",
  "<p>Select any text for the <strong>floating toolbar</strong>, type <code>/</code> for commands, or click <strong>Simulate Offline Chaos</strong> above to watch concurrent CRDT edits converge.</p>",
  "<ul><li><input type='checkbox' checked><p>Flat peer-indexed CRDT sequence + incremental projection</p></li><li><input type='checkbox'><p>Try <code>Tab</code> inside the table below to jump cells or append rows</p></li></ul>",
  "<table><tr><th>Feature</th><th>Status</th></tr><tr><td>CRDT Sync + Presence</td><td>Built-in (~79 kB gzip)</td></tr><tr><td>100k-char typing p50</td><td>~1.0 ms</td></tr></table>",
  "<aside class='callout' data-tone='info'>Architecture note<p>Every position has a permanent peer+counter ID. Toggle Dual-Schema Lens to see Pane B hide this callout without losing a single byte.</p></aside>",
].join(""), fullVocabulary);

const make100kDoc = (): Doc => {
  const words = [
    "zettel", "keeps", "every", "edit", "as", "a", "flat", "peer", "indexed", "sequence",
    "while", "incremental", "projection", "reconciles", "only", "the", "changed", "blocks",
    "keeping", "keystroke", "latency", "near", "one", "millisecond", "at", "scale",
  ];
  const chunks: string[] = ["# 100k-Character Stress Test\n\nType anywhere in this document and watch the live latency HUD above."];
  let chars = chunks[0]!.length;
  for (let i = 0; chars < 102_000; i++) {
    if (i % 40 === 0) {
      const h = `## Section ${Math.floor(i / 40) + 1}`;
      chunks.push(h);
      chars += h.length;
    } else if (i % 25 === 5) {
      const lst = `- List item ${i}a with **bold** context\n- List item ${i}b with _italic_ prose\n- List item ${i}c with \`inline code\``;
      chunks.push(lst);
      chars += lst.length;
    } else {
      let line = "";
      for (let w = 0; w < 22; w++) line += (w === 0 ? "" : " ") + words[(i * 7 + w * 3) % words.length]!;
      const p = line.charAt(0).toUpperCase() + line.slice(1) + ".";
      chunks.push(p);
      chars += p.length;
    }
  }
  return fromMarkdown(chunks.join("\n\n"), fullVocabulary);
};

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
  readonly wrapEl: HTMLElement;
  readonly tableBar: HTMLElement;
  readonly toggleEl: HTMLInputElement;
  editor: Editor;
  link: Link;
  presence: Presence<{ readonly name: string; readonly color: string; readonly cls: string }>;
  conn: Connection;
  stopOverlay: () => void;
  stopTableNav: () => void;
  isOnline: boolean;
  setOnline: (on: boolean) => void;
}

const peerConfig = [
  { id: "a" as const, name: "Alice", color: "#e11d48", cls: "z-remote-selection-a", paneId: "pane-a" },
  { id: "b" as const, name: "Bob", color: "#2563eb", cls: "z-remote-selection-b", paneId: "pane-b" },
];

let room: Room = createRoom({ snapshot: { seq: 0, doc: serialize(makeWelcomeDoc()) }, deliver: queueMicrotask });
let dualSchema = false;
let stressMode = false;
let chaosRunning = false;
let activeSide: Side | null = null;
const sides: Side[] = [];
const keyLatencies: number[] = [];

const syncBadge = document.getElementById("sync-badge")!;
const relayStats = document.getElementById("relay-stats")!;
const crdtStats = document.getElementById("crdt-stats")!;
const latencyHud = document.getElementById("latency-hud");
const wireCount = document.getElementById("wire-count")!;
const inspectorEl = document.getElementById("inspector")!;
const inspectorBody = document.getElementById("inspector-body")!;
const paneBLabel = document.getElementById("pane-b-schema-tag");
let inspectorTab: "wire" | "markdown" | "html" | "crdt" = "wire";

const recordKeyLatency = (ms: number): void => {
  keyLatencies.push(ms);
  if (keyLatencies.length > 50) keyLatencies.shift();
  if (!latencyHud) return;
  const sorted = [...keyLatencies].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)]!;
  latencyHud.textContent = `keystroke: ${ms.toFixed(1)} ms (p50 ${p50.toFixed(1)} ms)`;
};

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
  let liveChars = 0;
  for (const r of a.editor.doc.store.runs()) {
    if (r.deleted) tombstones++;
    else {
      liveRuns++;
      if (r.kind === "text") liveChars += r.text.length;
    }
  }
  crdtStats.textContent = `${liveChars.toLocaleString()} chars · ${liveRuns} runs · ${tombstones} tombstones`;
  wireCount.textContent = `${wireLog.length} recent frames`;

  if (inspectorEl.hidden) return;
  if (inspectorTab === "wire") {
    inspectorBody.textContent = wireLog.length === 0
      ? "Type, select text, or click Simulate Offline Chaos to watch live CRDT & presence frames..."
      : wireLog.map((w) => w.summary).join("\n");
  } else if (inspectorTab === "markdown") {
    inspectorBody.textContent = toMarkdown(a.editor.doc, {
      schema: a.editor.schema,
      writers: [calloutMd, highlightMd],
    }).slice(0, 8000);
  } else if (inspectorTab === "html") {
    inspectorBody.textContent = toHtml(a.editor.doc, fullVocabulary).slice(0, 8000);
  } else {
    inspectorBody.textContent = JSON.stringify(JSON.parse(bytesA), null, 2).slice(0, 6000);
  }
};

const refreshTableBar = (side: Side): void => {
  const ctx = tableContext(side.editor);
  side.tableBar.dataset["visible"] = String(ctx !== null);
};

const makePeerEditor = (id: "a" | "b", doc: Doc, peerSuffix: string): Editor => {
  const peer = `${id}/${peerSuffix}`;
  if (id === "b" && dualSchema) {
    return createEditor({ ...restrictedOptions, peer, doc });
  }
  return createCalloutEditor({ peer, doc, views: fullViews });
};

let mountEpoch = 0;

const teardownSides = (): void => {
  for (const s of sides.splice(0)) {
    s.stopOverlay();
    s.stopTableNav();
    s.presence.destroy();
    s.link.close();
    s.conn.close();
    s.editor.destroy();
    s.tableBar.replaceChildren();
  }
  activeSide = null;
};

const mountSession = (seedDoc: Doc, afterSeq = 0): void => {
  teardownSides();
  mountEpoch++;
  const epochTag = String(mountEpoch);

  for (const cfg of peerConfig) {
    const pane = document.getElementById(cfg.paneId)!;
    const editorEl = pane.querySelector<HTMLElement>(".editor")!;
    const wrapEl = pane.querySelector<HTMLElement>(".editor-wrap")!;
    const tableBar = pane.querySelector<HTMLElement>(".table-bar")!;
    const toggleEl = pane.querySelector<HTMLInputElement>(".online-toggle")!;
    toggleEl.checked = true;

    const editor = makePeerEditor(cfg.id, seedDoc, epochTag).mount(editorEl);
    const stopTableNav = attachTableNavigation(editor, editorEl);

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
    const link = connect(editor, { send, after: afterSeq });
    const presence = createPresence(editor, {
      user: { name: cfg.name, color: cfg.color, cls: cfg.cls },
      send,
      selectionClass: (p) => p.user.cls,
    });
    const stopOverlay = mountPresenceOverlay(presence, wrapEl);

    // Measure local input->commit latency in real time for the live HUD.
    let pendingInputAt: number | null = null;
    editorEl.addEventListener("beforeinput", () => { pendingInputAt = performance.now(); }, true);
    editor.onCommit(() => {
      if (pendingInputAt !== null) {
        recordKeyLatency(performance.now() - pendingInputAt);
        pendingInputAt = null;
      }
    });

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
      wrapEl,
      tableBar,
      toggleEl,
      editor,
      link,
      presence,
      conn,
      stopOverlay,
      stopTableNav,
      isOnline,
      setOnline: (on) => {
        isOnline = on;
        side.isOnline = on;
        toggleEl.checked = on;
        conn.close();
        if (on) {
          conn = room.connect((msg) => {
            if (isPresenceMessage(msg)) presence.receive(msg);
            else link.receive(msg);
            refreshInspector();
          });
          side.conn = conn;
          link.reconnect(send);
          presence.broadcast();
        }
        refreshInspector();
      },
    };
    sides.push(side);

    editorEl.addEventListener("focusin", () => { activeSide = side; });
    toggleEl.onchange = () => side.setOnline(toggleEl.checked);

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

  if (paneBLabel) {
    paneBLabel.textContent = dualSchema ? "Restricted schema (no callouts/tables)" : "";
    paneBLabel.hidden = !dualSchema;
  }
  refreshInspector();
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
    slashDismissedKey = null;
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

// --- 1-Click Interactive Demo Controls ---
const liveBlockIds = (editor: Editor): PositionId[] =>
  [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));

const chaosBtn = document.getElementById("btn-chaos");
chaosBtn?.addEventListener("click", () => {
  if (chaosRunning || sides.length < 2) return;
  chaosRunning = true;
  const [a, b] = sides as [Side, Side];
  chaosBtn.textContent = "Diverging offline…";

  // 1. Take Bob offline so edits diverge cleanly.
  b.setOnline(false);

  // 2. Concurrent edits by Alice and Bob on the same paragraph + overlapping formatting!
  const blocksA = liveBlockIds(a.editor);
  const blocksB = liveBlockIds(b.editor);
  const pA = blocksA[1] ?? blocksA[0]!;
  const pB = blocksB[1] ?? blocksB[0]!;

  a.editor.select({ anchor: { block: pA, offset: 0 } });
  a.editor.type("[Alice online] ");
  a.editor.select({ anchor: { block: pA, offset: 0 }, focus: { block: pA, offset: 14 } });
  a.editor.run(toggleMark(marks.bold));

  b.editor.select({ anchor: { block: pB, offset: 0 } });
  b.editor.type("[Bob offline] ");
  b.editor.select({ anchor: { block: pB, offset: 0 }, focus: { block: pB, offset: 13 } });
  b.editor.run(toggleMark(marks.italic));

  refreshInspector();

  // 3. Reconnect Bob after 900ms so visitors watch byte-identical CRDT convergence live.
  setTimeout(() => {
    b.setOnline(true);
    chaosBtn.textContent = "Simulate Offline Chaos";
    chaosRunning = false;
    refreshInspector();
  }, 900);
});

const dualBtn = document.getElementById("btn-dual-schema");
dualBtn?.addEventListener("click", () => {
  dualSchema = !dualSchema;
  dualBtn.setAttribute("aria-pressed", String(dualSchema));
  // Re-mount both peers from the exact live CRDT snapshot at the current relay seq.
  const snap = room.compact();
  mountSession(deserialize(snap.doc), snap.seq);
});

const stressBtn = document.getElementById("btn-stress");
stressBtn?.addEventListener("click", () => {
  stressMode = !stressMode;
  stressBtn.setAttribute("aria-pressed", String(stressMode));
  stressBtn.textContent = stressMode ? "Back to Welcome Doc" : "Load 100k Chars";
  keyLatencies.length = 0;
  if (latencyHud) latencyHud.textContent = stressMode ? "100k loaded — type anywhere!" : "keystroke: —";
  const nextDoc = stressMode ? make100kDoc() : makeWelcomeDoc();
  wireLog.length = 0;
  room = createRoom({ snapshot: { seq: 0, doc: serialize(nextDoc) }, deliver: queueMicrotask });
  mountSession(nextDoc, 0);
});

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

mountSession(makeWelcomeDoc(), 0);
