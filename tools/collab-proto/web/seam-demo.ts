import { registerCommentIsland, type ReactionSummary } from "@zettel/island-comment";
import { createEditor, type Editor } from "@zettel/editor";
import type { Allocator, Doc, Op, PositionId, Run, Transaction } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { parsePositionId } from "@zettel/model";
import { loadDoc, nextCounterFor, type TxnFile } from "../src/doc-dir.ts";
import { txnToJson, txnFromJson, envelopeOf, txnOf, rangeToken, type TxnEnvelope } from "../src/txn-io.ts";
import {
  buildComment, buildReply, buildResolve, buildRetractThread, buildRetractReply, buildReact, readThreads, type Thread,
  layoutRail, type Card, timesFromEnvelopes, blocksToHtml,
} from "@zettel/marginalia";
import type { CommitOrigin } from "@zettel/view-dom";
import { nextDoor, withDoor, nativeDoorFor, dispatchWithDoor, SEAM_DEMO_DOORS, type DoorState } from "./seam-demo-doors.ts";

// THE SEAM ACCEPTANCE PAGE — a SECOND, SEPARATE consumer from web/main.ts (the newsprint
// surface: a bespoke projection rendered over the headless `Client`/client-core). Two
// consumers, two pages (see web/build.mjs's `buildSeamDemo` / web/seam-demo.html) — this
// page exists to prove ADR 017's mount transaction seam end-to-end, not to replace the
// product surface. ADR 017 gave @zettel/editor's mount a real transaction I/O surface, so
// this page MOUNTS THE REAL EDITOR (@zettel/editor's createEditor) instead of owning a
// parallel doc/commit loop over a headless `Client`: local prose edits are native
// contenteditable input handled by mount itself (the same "edit"-origin commit path typing
// always used); `editor.onCommit` is this page's ONLY broadcast trigger (serialize via
// txn-io, POST to the butler); `editor.applyExternal` is this page's ONLY remote-integration
// path (replacing the old `Client.integrate` + full doc rebuild). No more page-owned doc, no
// more page-owned beforeinput/caret-mapping plumbing (pointToOffset/setCaret/walk) — mount
// already does all of that, better, as part of driving the real seam.
//
// Comment REPLY and RESOLVE now go through the seam too: `buildReply`/`buildResolve`
// (src/comments.ts) mint fresh PositionIds via a small per-call `Allocator` this page
// builds from the txn filenames' range tokens under this agent (`nextCounterFor`, doc-dir.ts
// — deriving the next free counter from the append-only filing system, the authoritative
// ledger, never a doc walk), then `editor.dispatch(txn.ops)` commits them. This is now
// id-safe: `dispatch` (packages/view-dom/src/txn-loop.ts's `commit`) observes every id it
// commits into mount's OWN allocator — symmetric with `applyExternal`'s Pin 1 clock-advance
// — so a page-minted reply/resolve id can never collide with mount's next native-edit id
// (see mount.dispatch.test.ts's "Pin 1 symmetry" test, and this fix's own commit).
//
// In-text comment HIGHLIGHTS now work too, via a real consumer-facing seam: core
// `mount()` (packages/view-dom/src/mount.ts) always had a `decorations?: (doc) => readonly
// Decoration[]` option, but `createEditor` only re-exposed it indirectly through
// `decorate()` — a per-blockType PLAIN-TEXT tokenizer, no use for a mark-anchored,
// arbitrary-offset highlight. `@zettel/editor`'s `createEditor` now accepts its OWN
// `decorations` option (packages/editor/src/editor.ts) that passes straight through to
// mount's, concatenated with `decorate()`'s tokenizer output — an editor-layer
// pass-through, not a new view-dom surface. `decorations` below builds one `Decoration`
// per OPEN thread from `readThreads`' resolved anchor, reusing the EXACT SAME reading rule
// web/main.ts's `renderText` uses (skip resolved, join mark->thread by handle) — one
// resolved-thread policy, not forked twice.
//
// Comment CREATION now goes through the seam too (the GAP the mount-transaction-seam slice
// left open is closed). `buildComment` (src/comments.ts) needs the CURRENT SELECTION's
// [from, to) as MODEL offsets; `Editor` now exposes that mapping as a real (non-debug)
// accessor — `editor.selectionOffsets()` (packages/editor/src/editor.ts, re-exposing
// `MountHandle.selectionOffsets`, mount.ts) — running the SAME resolveRange path onInput/
// dispatch use, NOT the TEST/DEBUG-ONLY `debugResolveDomPoint` this page could never reach.
// The floating `#commentBtn` reads `selectionOffsets()` on a text selection and
// `editor.dispatch(buildComment(...).ops)` files the thread — same commit → broadcast →
// repaint path reply/resolve already use, no page-owned DOM→offset plumbing resurrected.
// LIMITATION (inherited, Minor): `selectionOffsets()` is root-binding-only — a selection
// inside a table cell resolves to null (the same nested-host limitation as applyExternal's
// caret snapshot), so the comment button simply doesn't appear for a cell selection.
// Comment threads render (rail + appendix via `readThreads`, in-text highlight via
// `decorations`); create/reply/resolve now all work end-to-end.

registerCommentIsland();

const params = new URLSearchParams(location.search);
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const AGENT = params.get("agent") ?? "julian";
const GAP = 12;

const $ = (id: string) => document.getElementById(id)!;
$("agent").textContent = AGENT;

let editor: Editor | null = null;
let activeHandle: string | null = null;
let showDeleted = false; // UI-only toggle (never record content) — reveals deleted threads/replies struck
let panelHandle: string | null = null;   // which thread's panel is open (UI state, never record)
let panelWidth = 380;                     // px (UI state)

// tv:0 wire bookkeeping (txn-io.ts stays this client's own concern, per ADR 017's scope):
// which txn filenames this session has already sent-or-seen, and the Lamport clock every
// locally-produced envelope stamps strictly above.
let seen = new Set<string>();
let clock = 0;

// A reply's claimed time lives in its txn envelope (wire metadata), not the record — see
// `timesFromEnvelopes` (src/reply-render.ts). Rebuilt from every envelope this session knows
// about (load's cold batch + refresh's incremental batches) each time either ingests txns, so
// it always reflects the full set of envelopes fetched so far. Keyed "<agent>:<counter>" — a
// reply's time is `replyTimes.get(replyKey(reply.handle))`, where `reply.handle` is the
// `serializePositionId`-format id the "reply" marker op minted (comments.ts's `Reply.handle`).
let replyTimes = new Map<string, number>();

// meta.door (Task 6 fix round 2, corrected round 3): this page is a THIRD live browser
// surface (newsprint and web/main.ts each stamp their own doors already). See
// seam-demo-doors.ts's own header comment for the full reasoning, including the ORDERING RULE
// (build ops before staging a door -- never the reverse) every call site below must follow.
// Short version: every local commit -- native edit/undo/redo AND all six programmatic
// `editor.dispatch(...)` calls below alike -- broadcasts through this one `doorState`/
// `nextDoor` mechanism, because `CommitOrigin` cannot tell the six dispatch call sites apart
// from each other (though it DOES distinguish edit/undo/redo -- `broadcastLocal` reads that
// straight off `onCommit`'s own `meta.origin`, not through this state).
const doorState: DoorState = { current: null };
const replyKey = (handle: string): string => {
  const id = parsePositionId(handle);
  return `${id.agent}:${id.counter}`;
};

// ---- butler transport ------------------------------------------------------

const post = async (file: TxnFile): Promise<void> => {
  const res = await fetch(`${BUTLER}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
  if (!res.ok && res.status !== 409) console.error("POST /txn failed", res.status, await res.text());
};

const asFiles = (txns: { name: string; content: unknown }[]): TxnFile[] =>
  txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));

// Mirrors doc-dir.ts's own (unexported) canonical replay order. `applyExternal`'s causal
// ordering is the CALLER's contract (ADR 017: "the seam applies what it is given in the
// order given; tv:0's Lamport `seq` ordering lives in `txn-io`, not here") — so a batch of
// newly-fetched remote txns must be sorted this way before this page hands them to
// `editor.applyExternal`.
const fromCounter = (range: string): number => Number(range.split("-")[0]);
const orderKey = (a: { env: TxnEnvelope; name: string }, b: { env: TxnEnvelope; name: string }): number =>
  a.env.seq !== b.env.seq ? a.env.seq - b.env.seq
    : a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1
      : fromCounter(a.env.range) - fromCounter(b.env.range);

// The freshly-minted PositionIds a splice/mark/island op introduces (excludes `deleteIds`/
// `reviveIds` — those REFERENCE existing positions, not ones this commit minted). Used only
// to compute the counter RANGE a local commit consumed for the butler filename/envelope.
const idsInRun = (r: Run): PositionId[] =>
  r.kind === "text"
    ? Array.from({ length: r.text.length }, (_, i) => ({ agent: r.startId.agent, counter: r.startId.counter + i }))
    : [r.id];
const mintedIds = (op: Op): PositionId[] => {
  if (op.op === "splice") {
    const ids: PositionId[] = op.livenessId ? [op.livenessId] : [];
    if (op.insert) for (const r of op.insert.content) ids.push(...idsInRun(r));
    return ids;
  }
  if (op.op === "mark") return [op.markOp.id];
  if (op.op === "island") {
    // This page only ever dispatches ONE island-change family — the comment thread's
    // `setResolved` (comments.ts's `buildResolve`) — whose change payload always carries the
    // freshly-minted writing-op id as `.id` (index.ts's LWW register key). A narrow shape
    // read, deliberately scoped to that one family: txn-loop.ts's own `idsInOp` needs a
    // general island-facet `idsInChange` lookup (any island type, any change shape); this
    // page doesn't, since it never dispatches a table op or any other island family.
    const id = (op.change as { id?: PositionId }).id;
    return id ? [id] : [];
  }
  return [];
};
const usedRange = (ops: readonly Op[], agent: string): { from: number; to: number } | null => {
  let from = Infinity, to = -Infinity;
  for (const op of ops) for (const id of mintedIds(op)) {
    if (id.agent !== agent) continue;
    from = Math.min(from, id.counter);
    to = Math.max(to, id.counter);
  }
  return Number.isFinite(from) ? { from, to } : null;
};

// `editor.onCommit`'s ONLY listener (ADR 017 Task 2): every LOCAL commit — edit/undo/redo
// (native prose editing) and dispatch (reply/resolve, see the header comment) alike — is
// broadcast unconditionally. `applyExternal` deliberately does NOT fire `onCommit` (no
// echo), so there is no same-origin filtering to do here — unlike the old
// `Client.integrate`'s name-based dedupe, which this page still needs on the RECEIVE side
// (see `refresh` below).
//
// `origin` (fix round 3): the SECOND argument `onCommit`'s listener receives, now captured
// instead of discarded. `CommitOrigin` ("edit" | "dispatch" | "undo" | "redo") is the finest
// fact the mechanism knows about a NATIVE commit — three doors, not one collapsed "edit" —
// which `nativeDoorFor` (seam-demo-doors.ts) turns into the fallback `nextDoor` uses when no
// call site staged anything more specific.
const broadcastLocal = async (txn: Transaction, origin: CommitOrigin): Promise<void> => {
  const range = usedRange(txn.ops, AGENT);
  if (!range) { console.warn("collab-proto: local commit minted no ids under this agent, not broadcasting", txn); return; }
  const rangeTok = rangeToken(range.from, range.to);
  const name = `${AGENT}.${rangeTok}.json`;
  const seq = ++clock;
  // Read-and-clear the staged door (see `doorState`'s own doc comment, above) FIRST,
  // synchronously, before anything async -- a commit with nothing staged falls back to
  // `nativeDoorFor(origin)`: edit/undo/redo get their own door; an (unreachable in practice)
  // uninstrumented dispatch falls back to the generic edit door.
  const door = nextDoor(doorState, nativeDoorFor(origin));
  const json = txnToJson(envelopeOf(withDoor(txn, door), rangeTok, { seq, time: Date.now() }));
  seen.add(name); // so a later `refresh()` echo of our own txn (butler broadcasts everything) is skipped
  await post({ name, json });
};

// CSS class names can't carry `.` (serializePositionId's own agent/counter separator), so
// a thread's handle is slugged into a class token this page can both EMIT (in `decorations`
// below) and QUERY BACK (in `renderRail`, for the rail card's anchorY) — `Decoration`'s
// shape (packages/projection/src/segment.ts) is `{from, to, className}` only, no separate
// id/data-attribute channel, so the class token IS the anchor handle.
const threadClass = (handle: string): string => `thread-${handle.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

// `createEditor`'s `decorations` pass-through (see the header comment): one `Decoration`
// per OPEN thread, covering its resolved comment-mark anchor. Same resolved-thread policy
// as web/main.ts's `renderText` (skip resolved, anchor from `readThreads`'s join-by-handle)
// — read once here, not forked. `.comment`/`.comment.active` are the SAME classes
// index.html/seam-demo.html already style (shared with web/main.ts's in-text spans).
const decorations = (doc: Doc): readonly Decoration[] => {
  const out: Decoration[] = [];
  for (const t of readThreads(doc)) {
    if (!t.anchor || t.resolved) continue;
    const cls = `comment ${threadClass(t.handle)}` + (t.handle === activeHandle ? " active" : "");
    out.push({ from: t.anchor.from, to: t.anchor.to, className: cls });
  }
  return out;
};

// Cold load constructs the doc BEFORE mounting (ADR 017: "the prototype's current
// pattern"); `applyExternal` (below) is for the live/catch-up delta path only.
const load = async (): Promise<void> => {
  const res = await fetch(`${BUTLER}/doc`);
  if (!res.ok) { setStatus(`no doc (${res.status})`, false); return; }
  const body = (await res.json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  const files = asFiles(body.txns);
  seen = new Set(files.map((f) => f.name));
  const envelopes = files.map((f) => txnFromJson(f.json));
  clock = envelopes.reduce((m, e) => Math.max(m, e.seq), 0);
  replyTimes = timesFromEnvelopes(envelopes.map((e) => ({ agent: e.agent, range: e.range, time: e.meta.time })));
  const seedDoc = loadDoc(JSON.stringify(body.base), files);

  editor = createEditor({ agent: AGENT, doc: seedDoc, decorations });
  editor.mount($("doc"));
  editor.onCommit((txn, meta) => { void broadcastLocal(txn, meta.origin); }); // transactions OUT
  editor.subscribe(() => render()); // doc-change ping (fires for both local commits and applyExternal)

  render();
  setStatus("live", true);
};

// Transactions IN (ADR 017 Task 4): fetch whatever's new, sort into the canonical replay
// order, and integrate the WHOLE batch through `applyExternal` in one call (one re-render —
// amendment 2), instead of the old `Client.integrate` + full doc rebuild via `loadDoc`.
const refresh = async (): Promise<void> => {
  if (!editor) return;
  const res = await fetch(`${BUTLER}/txns`);
  if (!res.ok) return;
  const body = (await res.json()) as { txns: { name: string; content: unknown }[] };
  const fresh = asFiles(body.txns).filter((f) => !seen.has(f.name));
  if (fresh.length === 0) return;
  const loaded = fresh.map((f) => ({ env: txnFromJson(f.json), name: f.name }));
  for (const l of loaded) { seen.add(l.name); clock = Math.max(clock, l.env.seq); }
  for (const [k, v] of timesFromEnvelopes(loaded.map((l) => ({ agent: l.env.agent, range: l.env.range, time: l.env.meta.time }))))
    replyTimes.set(k, v);
  loaded.sort(orderKey);
  editor.applyExternal(loaded.map((l) => txnOf(l.env)));
};

const connect = (): void => {
  const es = new EventSource(`${BUTLER}/events`);
  es.addEventListener("txn", () => void refresh());
  es.onopen = () => setStatus("live", true);
  es.onerror = () => setStatus("reconnecting…", false);
};

const setStatus = (text: string, live: boolean): void => {
  const el = $("status");
  el.textContent = text;
  el.className = live ? "live" : "";
};

// A small, per-call `Allocator` for the comment ops this page still MINTS ids for (comment/
// reply/resolve — see the header comment). Seeded fresh, every call, from the txn filenames'
// RANGE TOKENS — `seen` holds every file this session knows (loaded, emitted, and received),
// each named `<agent>.<range>.json` — so `nextCounterFor` derives the next free counter from the
// authoritative filing system, never a doc walk. This clears EVERY counter this agent has spent,
// livenessIds on native-edit tombstones included (which a doc walk misses), so a reload never re-
// sells one. Built lazily (not held as long-lived state) so an op fired after other edits (local
// broadcast adds to `seen` synchronously; remote via `refresh`) always seeds from the latest ledger.
const freshAlloc = (): Allocator => {
  let next = nextCounterFor(seen, AGENT);
  return {
    agent: AGENT,
    alloc: (n) => Array.from({ length: n }, () => ({ agent: AGENT, counter: next++ })),
    // Never called by buildReply/buildResolve today (neither integrates a peer's ids), but
    // implemented for real (not a stub) to satisfy `Allocator`'s contract honestly — same
    // semantics as `@zettel/model`'s own `createAllocator`.
    observe: (id) => { if (id.agent === AGENT && id.counter >= next) next = id.counter + 1; },
  };
};

// ---- rendering (comment rail + appendix only — mount owns the prose DOM) ---------------

const render = (): void => {
  if (!editor) return;
  const threads = readThreads(editor.doc, { showDeleted });
  renderRail(threads);
  renderAppendix(threads);
  renderPanel();
};

// Reaction chips + picker — the interactive counterpart to `buildCard`'s read-only chips
// (above). One `reactionRow` per target: the thread handle for the opening comment, or a
// reply's handle. Clicking an existing chip or a picker emoji TOGGLES the acting agent's
// reaction for that target via feature-1's `react` op (comments.ts's `buildReact`),
// dispatched the same way Resolve/Retract are — `editor.dispatch`, no manual post/render.
const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"];
const reactionRow = (target: string, summaries: readonly ReactionSummary[]): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";
  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.className = "chip" + (s.agents.includes(AGENT) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    chip.onclick = (e) => { e.stopPropagation(); toggleReaction(target, s.emoji, !s.agents.includes(AGENT)); };
    row.appendChild(chip);
  }
  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button"); plus.className = "chip ghost"; plus.textContent = "＋";
  const tray = document.createElement("span"); tray.className = "rx-tray"; tray.hidden = true;
  for (const emoji of PICKER) {
    const b = document.createElement("button"); b.className = "chip"; b.textContent = emoji;
    b.onclick = (e) => { e.stopPropagation(); const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(AGENT) ?? false; toggleReaction(target, emoji, !present); };
    tray.appendChild(b);
  }
  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.appendChild(plus); add.appendChild(tray); row.appendChild(add);
  return row;
};

const toggleReaction = (target: string, emoji: string, value: boolean): void => {
  if (!editor || !panelHandle) return;
  const ed = editor, handle = panelHandle; // stable `const` aliases -- see dispatchWithDoor's own doc comment on why the closure below needs them, not the outer `let`s
  dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.react, () =>
    buildReact(ed.doc, AGENT, freshAlloc(), handle, target, emoji, value).ops);
};

// The panel drawer's own render — shows/hides `#panel` by `panelHandle` (UI state only, see
// above). This slice is the SHELL: visibility + width only, body left empty for Task 5 to fill.
const panelEl = () => document.getElementById("panel")!;
const renderPanel = (): void => {
  const el = panelEl();
  if (!panelHandle || !editor) { el.hidden = true; return; }
  const thread = readThreads(editor.doc, { showDeleted }).find((t) => t.handle === panelHandle);
  if (!thread) { el.hidden = true; return; }
  el.hidden = false;
  el.style.width = `${panelWidth}px`;
  const body = document.getElementById("panelBody")!;
  body.innerHTML = "";

  // Header: anchor excerpt — orphan-card styled when the commented text is gone (`thread.anchor
  // === null`, `anchorText` is "" — showDeleted's reading, see comments.ts's `Thread`), so a
  // comment never loses its place even once its anchor text has been edited away.
  const head = document.createElement("div");
  head.className = "panel-head";
  const excerpt = document.createElement("div");
  excerpt.className = "panel-excerpt" + (thread.anchorText ? "" : " orphan");
  excerpt.textContent = thread.anchorText || "(commented text deleted)";
  head.appendChild(excerpt);
  head.appendChild(reactionRow(thread.handle, thread.reactions));
  body.appendChild(head);

  // Replies: author · claimed-time (or "retracted by <agent>" if deleted, under showDeleted),
  // rendered via `blocksToHtml` (Task 7; wraps `blockToHtml`, Task 2) — SAFE escaped HTML,
  // assigned to innerHTML directly (text + href already escaped there; do not escape again or
  // use textContent).
  for (const r of thread.replies) {
    const box = document.createElement("div");
    box.className = "panel-reply" + (r.deleted ? " deleted" : "");
    const meta = document.createElement("div");
    meta.className = "panel-meta";
    const t = replyTimes.get(replyKey(r.handle));
    meta.textContent = r.deleted
      ? `${r.author} · retracted by ${r.deletedBy ?? "?"}`
      : t ? `${r.author} · ${new Date(t).toLocaleString()}` : r.author;
    box.appendChild(meta);
    const bodies = document.createElement("div");
    bodies.className = "turn-bodies";
    bodies.innerHTML = blocksToHtml(r.blocks);
    box.appendChild(bodies);
    box.appendChild(reactionRow(r.handle, r.reactions));
    body.appendChild(box);
  }
};

const renderAppendix = (threads: Thread[]): void => {
  const el = $("appendix");
  el.innerHTML = "";
  if (threads.length === 0) return;
  const h = document.createElement("h3");
  h.textContent = `Comments (${threads.length})`;
  el.appendChild(h);
  for (const t of threads) {
    const d = document.createElement("div");
    d.className = "appx" + (t.resolved ? " resolved" : "");
    d.textContent = `“${t.anchorText || "(deleted)"}” — ${t.replies.length} repl${t.replies.length === 1 ? "y" : "ies"}${t.resolved ? " · resolved" : ""}`;
    el.appendChild(d);
  }
};

const renderRail = (threads: Thread[]): void => {
  const rail = $("rail");
  rail.innerHTML = "";
  const open = threads.filter((t) => !t.resolved && (!t.deleted || showDeleted));
  const railTop = rail.getBoundingClientRect().top;

  // anchorY from each thread's own in-text highlight span (mount now renders one per
  // `decorations` above — same layout-anchoring approach web/main.ts's renderRail uses over
  // its own `.comment[data-handle]` spans, keyed here by the `threadClass` slug instead of a
  // data attribute since `Decoration` carries no id channel). Falls back to 0 (stack from
  // rail top) if the anchor text was since deleted and the span never rendered.
  const cards: Card[] = [];
  const built = new Map<string, HTMLElement>();
  for (const t of open) {
    const card = buildCard(t);
    rail.appendChild(card); // append to measure height
    built.set(t.handle, card);
    const span = document.querySelector<HTMLElement>(`.${CSS.escape(threadClass(t.handle))}`);
    const anchorY = span ? span.getBoundingClientRect().top - railTop : 0;
    cards.push({ id: t.handle, anchorY: Math.max(0, anchorY), height: card.offsetHeight, active: t.handle === activeHandle });
  }
  for (const p of layoutRail(cards, GAP)) {
    const el = built.get(p.id)!;
    el.style.top = `${p.y}px`;
  }
};

// Reply + resolve go through the seam (see the header comment); CREATION goes through it
// too now, via the floating `#commentBtn` wired below (`wireCommentCreation`).
const buildCard = (t: Thread): HTMLElement => {
  const card = document.createElement("div");
  card.className = "card" + (t.handle === activeHandle ? " active" : "");
  card.onclick = () => {
    activeHandle = t.handle;
    panelHandle = t.handle; // open the panel drawer for this thread (UI state, never a record op)
    render();
  };
  if (t.deleted) {
    card.classList.add("deleted");
    const s = slugOf(t.deletedBy);
    if (s) card.classList.add(`del-author-${s}`);
  }

  if (t.anchorText) {
    const snip = document.createElement("div");
    snip.className = "snip";
    snip.textContent = t.anchorText;
    card.appendChild(snip);
  }
  for (const r of t.replies) {
    const d = document.createElement("div");
    d.className = "reply" + (r.deleted ? " deleted" : "");
    d.innerHTML = `<span class="who">${escapeHtml(r.author)}</span> `;
    d.appendChild(document.createTextNode(r.text));
    if (!r.deleted) {
      const rm = document.createElement("button");
      rm.className = "mini";
      rm.textContent = "Retract";
      rm.onclick = (e) => {
        e.stopPropagation();
        // buildRetractReply -> replyBlockRange throws "retract-reply: reply block not found"
        // whenever the target marker isn't live -- a REACHABLE path on a multi-agent surface (a
        // peer's concurrent retract landing between this session's last render and this
        // click), not a hypothetical. dispatchWithDoor builds before staging, so that throw
        // never leaves a stale door for the next commit (see its own doc comment).
        if (editor) {
          const ed = editor;
          dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.retractReply, () =>
            buildRetractReply(ed.doc, AGENT, freshAlloc(), t.handle, r.handle).ops);
        }
      };
      d.appendChild(rm);
    }
    card.appendChild(d);
  }

  // Reaction chips (read-only in this slice; the interactive picker lands with the panel).
  if (t.reactions.length > 0) {
    const chips = document.createElement("div");
    chips.className = "chips";
    for (const r of t.reactions) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.title = r.agents.join(", ");
      chip.textContent = `${r.emoji} ${r.count}`;
      chips.appendChild(chip);
    }
    card.appendChild(chips);
  }

  // Transactions OUT for both: `editor.dispatch` commits (origin "dispatch"), which fires
  // `onCommit` -> `broadcastLocal` -> POST, same as any local edit — no manual post() call
  // needed here. `editor.subscribe` (wired in `load`) re-renders after the commit's syncDom,
  // so no manual render() call is needed either.
  const input = document.createElement("input");
  input.placeholder = "Reply…";
  input.onkeydown = (e) => {
    if (e.key === "Enter" && input.value.trim() && editor) {
      const ed = editor;
      dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.reply, () =>
        buildReply(ed.doc, AGENT, freshAlloc(), t.handle, input.value.trim()).ops);
      input.value = "";
    }
  };
  card.appendChild(input);

  const row = document.createElement("div");
  row.className = "row";
  if (!t.deleted) {
    const resolveBtn = document.createElement("button");
    resolveBtn.textContent = "Resolve";
    resolveBtn.onclick = (e) => {
      e.stopPropagation(); // don't also trigger card.onclick's activeHandle toggle
      if (!editor) return;
      const ed = editor;
      dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.resolve, () =>
        buildResolve(ed.doc, AGENT, freshAlloc(), t.handle).ops);
    };
    row.appendChild(resolveBtn);

    const retractBtn = document.createElement("button");
    retractBtn.textContent = "Retract";
    retractBtn.onclick = (e) => {
      e.stopPropagation();
      if (!editor) return;
      const ed = editor;
      dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.retractThread, () =>
        buildRetractThread(ed.doc, AGENT, freshAlloc(), t.handle).ops);
    };
    row.appendChild(retractBtn);
  }
  card.appendChild(row);
  return card;
};

// ---- comment creation (transactions OUT, via the selection→offset seam) -----------------

// The floating "💬 Comment" affordance. Shown on a non-collapsed text selection whose model
// range `editor.selectionOffsets()` can resolve — the production selection→model-offset seam
// (ADR 017) that replaces web/main.ts's page-owned `pointToOffset` plumbing. A cell selection
// resolves to null (Minor nested-host limitation), so the button just stays hidden there.
const wireCommentCreation = (): void => {
  const commentBtn = $("commentBtn") as HTMLButtonElement;

  // Position the button under the live selection when it maps to a real (from < to) model
  // range; hide it otherwise. Selection-rect geometry is pure view positioning — it does NOT
  // re-derive offsets (that's `selectionOffsets()`'s job), so no DOM→offset plumbing returns.
  document.addEventListener("selectionchange", () => {
    const range = editor?.selectionOffsets();
    const sel = window.getSelection();
    if (!editor || !range || range.from >= range.to || !sel || sel.rangeCount === 0) {
      commentBtn.style.display = "none";
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    commentBtn.style.display = "block";
    commentBtn.style.left = `${rect.left + window.scrollX}px`;
    commentBtn.style.top = `${rect.bottom + window.scrollY + 4}px`;
  });

  // File the thread over the current selection: `buildComment` mints the marginalia marker (if
  // absent) + comment-thread island + anchoring comment mark, and `editor.dispatch` commits it
  // — firing onCommit → broadcastLocal → POST and subscribe → render, exactly like reply/resolve.
  // `activeHandle` is set BEFORE dispatch so the commit's own re-project renders the new thread's
  // in-text highlight already `.active`.
  commentBtn.onclick = () => {
    const range = editor?.selectionOffsets();
    if (!editor || !range || range.from >= range.to) return;
    const ed = editor;
    dispatchWithDoor(ed, doorState, SEAM_DEMO_DOORS.comment, () => {
      const built = buildComment(ed.doc, AGENT, freshAlloc(), range.from, range.to);
      activeHandle = built.handle; // set inside the build step -- still before dispatch, same as before
      return built.txn.ops;
    });
    commentBtn.style.display = "none";
  };
};

// ---- utils -----------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

// A deleted thread/reply's deleter agent → a CSS-class slug for `del-author-<slug>` (mirrors
// packages/view-dom/src/render.ts's own `slugOf`, same convention). Non-string/empty ⇒ undefined.
const slugOf = (deletedBy: unknown): string | undefined => {
  if (typeof deletedBy !== "string" || deletedBy.length === 0) return undefined;
  const s = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.length > 0 ? s : undefined;
};

// ---- go --------------------------------------------------------------------

const td = document.getElementById("toggleDeleted");
if (td) td.onclick = () => { showDeleted = !showDeleted; td.classList.toggle("on", showDeleted); render(); };

// Panel drawer wiring (UI state only — `panelHandle`/`panelWidth` never enter a dispatch):
// close button hides the drawer; the left-edge handle drag-resizes it. Wired once here, not
// inside `render()`/`renderPanel()`, since the drawer's DOM nodes are static markup.
const panelClose = document.getElementById("panelClose");
if (panelClose) panelClose.onclick = () => { panelHandle = null; renderPanel(); };
const panelResize = document.getElementById("panelResize");
if (panelResize) {
  panelResize.addEventListener("mousedown", (down) => {
    down.preventDefault();
    const move = (e: MouseEvent) => {
      panelWidth = Math.max(280, Math.min(window.innerWidth * 0.7, window.innerWidth - e.clientX));
      panelEl().style.width = `${panelWidth}px`;
    };
    const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
}

wireCommentCreation();
void load().then(connect);
window.addEventListener("resize", () => editor && render());
