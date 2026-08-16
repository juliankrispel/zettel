import { serialize, positionCount, positionIdAt, type Allocator } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { renderHomepage } from "../src/render.ts";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { txnFromJson, txnOf, rangeStart } from "../../collab-proto/src/txn-io.ts";
import { layoutRail, readMarginalia, readGlosses, timesFromEnvelopes, seatsInDoc, type Card, type Annotation } from "@zettel/marginalia";
import { RegionEditors } from "./region-editors.ts";
import { buildRetractGloss, buildEditGlossBody } from "./gloss-command.ts";
import { anchorTop, buildSlip, type SlipHandlers } from "./rail.ts";
import { buildPanelBody, type PanelHandlers } from "./panel.ts";
import { spanOf, contentStartOf, mountSelectionAffordance } from "./selection-affordance.ts";
import { createSelectionActions } from "./selection-actions.ts";
import { mountGlossSlips } from "./gloss-slips.ts";
import { guard } from "./guard.ts";
import { renderRoster, type Seat } from "./presence.ts";
import { mentionableFrom, type MentionableSeat } from "./mention-menu.ts";
import { createReliablePoster, type WireFile } from "../../collab-proto/web/reliable-post.ts";

// The newsprint surface: the homepage's own projection (render.ts, imported not forked) IS the
// collaboration view. We render it addressable (data-pos handles per block), transplant it into
// the page, and layer comments / real in-place editing / showDeleted / live SSE on top — all
// through the same record + txn transport as every other agent. Editing itself is delegated to
// `RegionEditors` (Task 4): one `@zettel/editor` mount per editable `data-pos` region, each a
// record-native sub-doc of the full record (Pin 5 — see region-editors.ts's own doc comment).

registerCommentIsland();
registerGlossIsland();
// A blank query param (`?agent=`, the trailing-`=` form) is not null — `??` would let it
// through as a "valid" identity, which then connects to the butler as `?as=`, which the
// butler treats as anonymous: the tab's own presence square silently disappears from
// everyone's roster in exactly the case (an empty identity) where it matters most. Coerce
// blank the same way an absent param already falls back to the default.
const nonBlank = (s: string | null): string | null => (s !== null && s.trim() !== "" ? s : null);
const params = new URLSearchParams(location.search);
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const AGENT = nonBlank(params.get("agent")) ?? "julian";
const GAP = 14;

const $ = (id: string) => document.getElementById(id)!;
let client: Client | null = null;
let regions: RegionEditors | null = null;
let chrome = "";
let showDeleted = false;
let activeHandle: string | null = null;
let homepageScript = "";
let panelHandle: string | null = null; // which annotation's panel is open (UI state, never record)
let panelWidth = 380;                   // px (UI state)
// Requirement C: one-shot -- the handle of a gloss JUST created by the selection affordance,
// so the NEXT renderPanel() (and only that one) opens its body editor already in edit mode
// with the textarea focused. Cleared unconditionally inside renderPanel once read, so an
// unrelated later render (a reply, a remote txn, showDeleted) never re-forces edit mode.
let focusGlossHandle: string | null = null;
const seenReplies = new Set<string>(); // UI state: which replies have already faded in (never record)
// The butler's roster, last frame only — ephemeral presence, never a record byte (§5). Kept
// beside the render so the composer's @ menu can offer seats that are HERE as well as seats that
// have WRITTEN.
let rosterSeats: readonly string[] = [];

// TWO sets, deliberately not one.
//
// `mentionableSeats` is the MINTING set — roster ∪ record authors, INCLUDING self — handed to
// `Client.reply` at submit to decide which `@token`s become mention objects. A seat that is in
// neither stays plain text: the boundary the spec states out loud (Part D). Self must stay in
// here, or a hand-typed `@julian` would silently fail to become a mention.
//
// `menuSeats` is what the composer's `@` menu OFFERS: the same union minus self, ordered so the
// seat that is connected right now comes first. Narrowing what you are offered must never narrow
// what the record will honour, which is why these are separate functions rather than one with a
// flag.
const mentionableSeats = (): readonly string[] =>
  [...new Set([...rosterSeats, ...(client ? seatsInDoc(client.doc) : [])])].sort();

const menuSeats = (): readonly MentionableSeat[] =>
  mentionableFrom(rosterSeats, client ? seatsInDoc(client.doc) : [], AGENT);
let bannerTimer: ReturnType<typeof setTimeout> | undefined; // clears the guard banner; cleared per-call

// ---- transport (same butler as every agent) --------------------------------
const setSavingFailure = (reason: string, pendingCount: number): void => {
  const b = $("guardBanner");
  b.textContent =
    `Not saving — ${reason}. ${pendingCount} edit${pendingCount === 1 ? "" : "s"} ` +
    `${pendingCount === 1 ? "is" : "are"} not in the record yet. Keep this tab open; delivery is retried.`;
  b.classList.add("show");
  clearTimeout(bannerTimer);
};
const setSavingHealthy = (): void => {
  $("guardBanner").classList.remove("show");
};
const poster = createReliablePoster({ butler: BUTLER, onFailing: setSavingFailure, onHealthy: setSavingHealthy });
const post = (file: WireFile): void => {
  poster.post(file);
};
// A throwing record-mutating handler surfaces here and the surface STAYS MOUNTED (guard the
// white-screen failure class: no `void (async …)()` that lets a rejection vanish and a
// half-cleared re-render leave the page blank). `flash` (the runhead .who span) stays the
// register for benign validation messages; this banner is for a handler that actually threw.
const surface = (e: unknown): void => {
  console.error("handler failed", e);
  const b = $("guardBanner");
  b.textContent = "Something went wrong with that action — your text is safe. " + String(e);
  b.classList.add("show");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => b.classList.remove("show"), 6000);
};
const asFiles = (txns: { name: string; content: unknown }[]) => txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));
const load = async (): Promise<void> => {
  const [docRes, chromeRes] = await Promise.all([fetch(`${BUTLER}/doc`), fetch("./chrome.html")]);
  chrome = await chromeRes.text();
  const body = (await docRes.json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  client = new Client(AGENT, JSON.stringify(body.base), asFiles(body.txns));
  renderPage(true);
};

// The SAME causal order the Store/doc-dir.ts replay by (seq, then agent, then the batch's
// first counter). A region's own mount applies `applyExternal` txns IN ARRIVAL ORDER
// (txn-loop.ts — unlike the Store's canonical-order replay of the FULL doc), so a batch of
// remote files must be routed to `regions` pre-sorted, or a region's live doc could diverge
// from a re-extraction of the full doc (Pin 5).
const compareOrder = (a: { json: string }, b: { json: string }): number => {
  const ea = txnFromJson(a.json), eb = txnFromJson(b.json);
  return ea.seq !== eb.seq ? ea.seq - eb.seq
    : ea.agent < eb.agent ? -1 : ea.agent > eb.agent ? 1
      : rangeStart(ea.range) - rangeStart(eb.range);
};

const refresh = async (): Promise<void> => {
  if (!client) return;
  const body = (await (await fetch(`${BUTLER}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  const known = new Set(client.files().map((f) => f.name));
  const fresh = asFiles(body.txns).filter((f) => !known.has(f.name));
  if (fresh.length === 0) return;
  client.integrate(fresh); // CALLER-SYNC CONTRACT: fold every remote txn into the full doc first
  fresh.sort(compareOrder);
  for (const f of fresh) {
    const txn = txnOf(txnFromJson(f.json));
    if (!regions?.applyExternal(txn)) { renderPage(false); return; } // unroutable (or multi-region): a full re-render already reflects this whole batch
  }
  paintComments(); // a routed edit can shift text length; keep highlights/rail anchored correctly
};
// `?as=` is how this tab appears in everyone's roster — the same channel a `zettel watch`
// will use. Presence is ephemeral and butler-held; it never reaches the record (§5).
const connect = (): void => {
  const es = new EventSource(`${BUTLER}/events?as=${encodeURIComponent(AGENT)}`);
  es.addEventListener("txn", () => void refresh());
  // This listener is now the ONLY thing that draws the identity surface, so a malformed frame
  // must not throw past it and leave the roster (or the rest of the page) uninitialized — same
  // failure class `surface` already guards on every record-mutating handler in this file.
  es.addEventListener("presence", (e) => {
    try {
      const seats = JSON.parse((e as MessageEvent).data) as Seat[];
      rosterSeats = seats.map((s) => s.agent);
      renderRoster($("seats"), seats, AGENT);
    } catch (err) {
      surface(err);
    }
  });
};

// A per-call counting allocator for record-level commands built OUTSIDE any region editor
// (gloss creation — Finding 1: the gloss island lives in the marginalia region, no single
// block's sub-doc). Seeded from the append-only ledger's own filenames (doc-dir.ts's
// `nextCounterFor`, never a doc walk) — the same pattern `seam-demo.ts`'s own `freshAlloc` uses.
const freshAlloc = (): Allocator => {
  let next = nextCounterFor(client!.files().map((f) => f.name), AGENT);
  return {
    agent: AGENT,
    alloc: (n) => Array.from({ length: n }, () => ({ agent: AGENT, counter: next++ })),
    observe: (id) => { if (id.agent === AGENT && id.counter >= next) next = id.counter + 1; },
  };
};

// ---- render + transplant ---------------------------------------------------
const renderPage = (first: boolean): void => {
  if (!client) return;
  const full = renderHomepage(serialize(client.doc), chrome, { addressable: true, showDeleted });
  const parsed = new DOMParser().parseFromString(full, "text/html");
  if (first) {
    for (const st of parsed.querySelectorAll("style")) document.head.appendChild(st.cloneNode(true));
    homepageScript = parsed.querySelector("script")?.textContent ?? "";
  }
  $("page").innerHTML = parsed.querySelector("main")?.outerHTML ?? "";
  runHomepageScript(); // (re)draw figures + (re)bind glosses
  // NOTE: paintComments() is deliberately called AFTER regions.mountAll() below — mounting a
  // region editor does el.innerHTML="" and rebuilds its DOM, which would destroy any highlight
  // Ranges painted over the pre-mount text nodes. Comment highlights must map onto the FINAL
  // (editor-rendered) DOM, so we paint once the regions are mounted.
  // Real in-place editing: one @zettel/editor per editable data-pos region (region-editors.ts).
  // `onLocalTxn` is the CALLER-SYNC CONTRACT's other half — every region commit must fold into
  // the full doc (`client.commitLocal`) AND reach the wire (`post`); it does NOT re-render (the
  // region's own mount already reflects its own edit) but does repaint comment anchors, whose
  // DOM offsets can shift when a region's text length changes.
  // Caret survival (Finding 2): capture the focused region + its selection BEFORE tearing the
  // editors down, restore it AFTER the fresh mount. Every renderPage path that is NOT the region's
  // own commit (a showDeleted toggle, an unroutable/multi-region remote fallback) would otherwise
  // yank focus out of the region the user is editing.
  const focus = regions?.captureFocus() ?? null;
  regions?.destroyAll();
  // ONE high-water-seeded allocator shared across every region editor (region-editors.ts):
  // seeded from the append-only ledger's filenames (nextCounterFor — the SAME source freshAlloc
  // uses for gloss creation), so region edits never mint an id colliding with the AGENT-authored
  // record or with a sibling region. Recomputed each render: prior region commits have already
  // been posted (onLocalTxn), so the ledger's high-water reflects them.
  const seedCounter = nextCounterFor(client.files().map((f) => f.name), AGENT);
  regions = new RegionEditors($("page"), () => client!.doc, (txn) => {
    // Guard the most-hit record-mutating path (every keystroke's commit) against the white-screen
    // class, WITHOUT changing its timing: commitLocal stays synchronous and before paintComments
    // (so comment-anchor offsets are computed against the committed doc); only the async post is
    // guarded, and a synchronous commit throw is caught too. No renderPage here (no-re-render).
    try {
      const file = client!.commitLocal(txn, "homepage/region-edit");
      paintComments();
      guard(async () => { await post(file); }, surface);
    } catch (e) { surface(e); }
  }, AGENT, seedCounter);
  regions.mountAll();
  regions.restoreFocus(focus);
  paintComments(); // paint highlights + rail onto the final (editor-mounted) DOM
  renderPanel();   // refresh the open panel (if any) after every edit
};

// run the homepage's own JS (figures + gloss cards) isolated in an IIFE so top-level `const`
// can re-run on every render without redeclaration errors; clear its singleton card first.
const runHomepageScript = (): void => {
  document.getElementById("glosscard")?.remove();
  if (!homepageScript) return;
  const s = document.createElement("script");
  s.textContent = `;(function(){${homepageScript}\n})();`;
  document.body.appendChild(s);
  s.remove();
};

// ---- DOM range <-> record offset (via data-pos handles) --------------------
// spanOf/contentStartOf/pointToRecordOffset/resolveSelectionRange live in selection-affordance.ts
// now (doc-parameterized, not closed over `client`) so they're testable headless; only the
// REVERSE mapping (record offset -> DOM point, used solely for painting highlights/rail) stays
// here, since it has no test/extraction requirement of its own.
const recordOffsetToDomPoint = (offset: number): { node: Node; k: number } | null => {
  for (const span of document.querySelectorAll<HTMLElement>("#page [data-pos]")) {
    const start = contentStartOf(client!.doc, span);
    if (start === null) continue;
    const len = span.textContent!.length;
    if (offset < start || offset > start + len) continue;
    let acc = 0;
    const wk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    for (let n = wk.nextNode(); n; n = wk.nextNode()) {
      const t = n as Text;
      if (start + acc + t.length >= offset) return { node: t, k: offset - start - acc };
      acc += t.length;
    }
    return { node: span, k: 0 };
  }
  return null;
};

// ---- comments: highlight (Custom Highlight API) + margin rail ---------------
const paintComments = (): void => {
  if (!client || typeof Highlight === "undefined") { renderRail(); return; }
  const H = new Highlight(), A = new Highlight(), G = new Highlight();
  for (const t of client.threads()) {
    if (t.resolved || !t.anchor) continue; // resolved-reading policy: leaves the page
    const a = recordOffsetToDomPoint(t.anchor.from), b = recordOffsetToDomPoint(t.anchor.to);
    if (!a || !b) continue;
    const r = document.createRange();
    try { r.setStart(a.node, a.k); r.setEnd(b.node, b.k); } catch { continue; }
    (t.handle === activeHandle ? A : H).add(r);
  }
  for (const g of readGlosses(client.doc, { showDeleted })) {
    if (!g.anchor) continue;
    const a = recordOffsetToDomPoint(g.anchor.from), b = recordOffsetToDomPoint(g.anchor.to);
    if (!a || !b) continue;
    const r = document.createRange();
    try { r.setStart(a.node, a.k); r.setEnd(b.node, b.k); } catch { continue; }
    G.add(r);
  }
  CSS.highlights.set("comment", H);
  CSS.highlights.set("comment-active", A);
  CSS.highlights.set("gloss", G);
  renderRail();
};

const renderRail = (): void => {
  const rail = $("rail");
  rail.innerHTML = "";
  if (!client) return;
  const pageRect = $("page").getBoundingClientRect();
  // the rail lives in the reading measure's right margin — NOT off the full-bleed page edge.
  // Anchor it flush to the .measure box's right (its content is left-aligned, so that band is
  // empty), clamped so it can never slide off either edge on a narrow viewport.
  const measure = $("page").querySelector<HTMLElement>(".measure");
  const rightEdge = measure ? measure.getBoundingClientRect().right : pageRect.right;
  const railW = rail.offsetWidth || 300;
  const left = Math.min(Math.max(pageRect.left + 8, rightEdge - railW), pageRect.right - railW);
  rail.style.left = `${left + scrollX}px`;
  // readMarginalia concatenates comments-then-glosses (NOT anchorY order): keep a comment only
  // when it's open (!resolved && anchor); a gloss has no resolved state, so it's kept whenever
  // anchored. Handles are globally unique serialized ids, so comment/gloss handles never collide.
  const open = readMarginalia(client.doc, { showDeleted }).filter((a) => (a.type === "comment" ? !a.resolved && a.anchor : a.anchor));
  const cards: Card[] = [];
  const built = new Map<string, HTMLElement>();
  for (const a of open) {
    const slip = buildSlip(a, a.handle === activeHandle, slipHandlers);
    rail.appendChild(slip);
    built.set(a.handle, slip);
    // The anchor's SPAN is measured, not a caret at its start -- rail.ts's `anchorTop` owns that
    // (and the reason); both ends are passed, so a caller that drops `to` degrades to the
    // containing element's top rather than silently back to 0.
    const from = recordOffsetToDomPoint(a.anchor!.from);
    const to = recordOffsetToDomPoint(a.anchor!.to);
    const top = from ? anchorTop(from, to) : null;
    // top is viewport-relative, as is pageRect.top, so their difference is the scroll-invariant
    // offset from the page's own top -- which is the coordinate space the rail's cards live in.
    const y = top === null ? 0 : top - pageRect.top;
    cards.push({ id: a.handle, anchorY: Math.max(0, y), height: slip.offsetHeight, active: a.handle === activeHandle });
  }
  // layoutRail's contract (packages/marginalia/src/layout.ts:8): input MUST be sorted ascending
  // by anchorY. `open` is comments-then-glosses (readMarginalia's concatenation order), not
  // globally anchorY-ordered, so sort right before handing cards to layoutRail.
  cards.sort((x, y) => x.anchorY - y.anchorY);
  for (const p of layoutRail(cards, GAP)) built.get(p.id)!.style.top = `${p.y}px`;
};

// ---- comments/glosses: the panel drawer (the FULL actionable surface, Task 2.3) -----------
// The rail slip (above) is just a compact opener; reply/react/resolve/retract all live here.
// `renderPanel` reads through the SAME `readMarginalia` the rail does (by `panelHandle`), so
// it always reflects the doc as of the latest `renderPage` — never a stale snapshot from the
// click that opened it.
const buildPanelHandlers = (a: Annotation, handle: string): PanelHandlers => ({
  onReply: (text) => guard(async () => { await post(client!.replyMarkdown(handle, text, "homepage/reply", Date.now(), mentionableSeats())); renderPage(false); }, surface),
  onResolve: () => guard(async () => {
    await post(client!.resolve(handle, "homepage/resolve", Date.now()));
    if (panelHandle === handle) panelHandle = null; // the resolved annotation no longer has a panel to show
    renderPage(false);
  }, surface),
  onRetract: () => guard(async () => {
    if (a.type === "gloss") await post(client!.commitLocal(buildRetractGloss(client!.doc, AGENT, freshAlloc(), handle), "homepage/retractGloss"));
    else await post(client!.retractThread(handle, "homepage/retract", Date.now()));
    if (panelHandle === handle) panelHandle = null; // the retracted annotation no longer has a panel to show
    renderPage(false);
  }, surface),
  onReact: (target, emoji, value) => guard(async () => { await post(client!.react(handle, target, emoji, value, "homepage/react", Date.now())); renderPage(false); }, surface),
  // Task 2.4 (SPIKE, Path B): gloss-body editing is record-level, same as buildGloss/
  // buildRetractGloss above -- built against the FULL doc via a fresh high-water allocator and
  // folded in through `commitLocal` (never a region editor: the gloss island's body slot has
  // no on-page host to dispatch through -- see gloss-command.ts's buildEditGlossBody doc comment).
  onEditBody: (h, newText) => guard(async () => { await post(client!.commitLocal(buildEditGlossBody(client!.doc, AGENT, freshAlloc(), h, newText), "homepage/editGlossBody")); renderPage(false); }, surface),
});

const renderPanel = (): void => {
  const el = $("panel");
  if (!client || !panelHandle) { el.hidden = true; return; }
  const handle = panelHandle;
  const a = readMarginalia(client.doc, { showDeleted }).find((x) => x.handle === handle);
  if (!a) { el.hidden = true; return; }
  el.hidden = false;
  el.style.width = `${panelWidth}px`;
  // Reply times live in the txn ENVELOPE (wire metadata), not the record (reply-render.ts's
  // `timesFromEnvelopes`) — recomputed at every render from the full set of envelopes this
  // session knows about, same as seam-demo.ts's own `replyTimes`.
  const replyTimes = timesFromEnvelopes(client.files().map((f) => {
    const e = txnFromJson(f.json);
    return { agent: e.agent, range: e.range, time: e.meta.time };
  }));
  const body = $("panelBody");
  body.innerHTML = "";
  // Requirement C: consume the one-shot flag REGARDLESS of whether it matches `handle` — a
  // stale flag (the created gloss's panel was already closed/replaced by something else before
  // this render) must not leak into a later, unrelated render.
  const startEditingBody = focusGlossHandle === handle;
  focusGlossHandle = null;
  body.appendChild(buildPanelBody(a, { agent: AGENT, replyTimes, startEditingBody, seats: menuSeats }, buildPanelHandlers(a, handle), seenReplies));
  if (startEditingBody) body.querySelector<HTMLTextAreaElement>("textarea.panel-body-edit")?.focus();
};

const slipHandlers: SlipHandlers = {
  // A slip click both highlights the in-text anchor (`activeHandle`) AND opens the panel
  // drawer (`panelHandle`) — the panel is the full actionable surface (Task 2.3), the slip is
  // just its opener.
  onSelect: (handle) => { activeHandle = handle; panelHandle = handle; paintComments(); renderPanel(); },
};

// ---- selection -> comment / gloss -------------------------------------------
// Requirement A: ONE floating affordance (slip-styled, index.html's `.slip.selection-
// affordance` rules) replacing the old independent #commentBtn/#glossBtn — shown on mouseup
// over a real selection, hidden on collapse/Escape/either action (selection-affordance.ts).
//
// Requirement B (the actual defect, Finding 1): the WIRING (this adapter) supplies
// `createSelectionActions` (selection-actions.ts) with dependencies that have no
// focus/region/editor member at all, so gloss creation structurally cannot gate on one — a
// reading selection (no focused region editor) resolves exactly the same way a focused one
// would (both are just DOM text under a `[data-pos]` span, via `resolveSelectionRange`), so
// there is no correctness reason to prefer a focused one, and every reason not to: a focus gate
// here was the asymmetric bug that made gloss creation refuse-with-a-flash from a plain reading
// selection (fixed once already; region-editors.ts's `focusedRange()` — the method such a gate
// would have to call — has since been deleted).
const selectionActions = createSelectionActions({
  getDoc: () => client!.doc,
  agent: AGENT,
  alloc: freshAlloc,
  commitGloss: (txn) => { guard(async () => { await post(client!.commitLocal(txn, "homepage/gloss")); }, surface); },
  comment: (from, to) => {
    const { file, handle } = client!.comment(from, to, "homepage/comment", Date.now());
    activeHandle = handle;
    guard(async () => { await post(file); renderPage(false); }, surface);
    return handle;
  },
  // Open the just-created gloss's panel immediately, in edit mode, with the textarea focused
  // (Requirement C) instead of leaving the user to hunt the rail for where their new gloss went.
  openGlossForEditing: (handle) => {
    panelHandle = handle;
    activeHandle = handle;
    focusGlossHandle = handle;
    renderPage(false);
  },
  flash: (msg) => flash(msg), // `flash` itself is declared later in this file (TDZ) -- wrap so only the CALL is deferred
  clearSelection: () => getSelection()?.removeAllRanges(),
});
const affordance = mountSelectionAffordance($("page"), (node) => spanOf(node) !== null, {
  onComment: (r) => { if (client) selectionActions.onComment(r); },
  onGloss: (r) => { if (client) selectionActions.onGloss(r); },
});
document.body.appendChild(affordance.el);

// ---- glosses inside mounted region editors ---------------------------------
// chrome.html's own slip engine binds listeners PER ELEMENT when `runHomepageScript()` runs,
// and reads its words out of `data-g`. Read-only newsprint keeps both (mountAll skips
// non-editable regions before it clears anything), but an editable region is emptied and
// re-rendered from the model: its bound spans are gone and the decoration spans replacing them
// carry a className and nothing else. So editor-mounted glosses get one DELEGATED engine,
// mounted once on the stable `#page` element (never re-mounted per render, unlike the region
// editors it reads through), resolving the words from the model at hover time. `regions` is
// reassigned by every renderPage, so the closure — not a captured value — must do the lookup.
mountGlossSlips($("page"), (span) => regions?.glossTextForSpan(span));

// ---- panel drawer: close + drag-resize (UI state only, ported from seam-demo.ts:557-574) --
// Wired once here, not inside renderPanel(), since the drawer's DOM nodes are static markup
// (index.html); neither panelHandle nor panelWidth ever enters a dispatch/record op.
$("panelClose").onclick = () => { panelHandle = null; renderPanel(); };
$("panelResize").addEventListener("mousedown", (down) => {
  down.preventDefault();
  const move = (e: MouseEvent) => {
    panelWidth = Math.max(280, Math.min(window.innerWidth * 0.7, window.innerWidth - e.clientX));
    $("panel").style.width = `${panelWidth}px`;
  };
  const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
});

// ---- runhead controls ------------------------------------------------------
$("tDeleted").onclick = () => { showDeleted = !showDeleted; $("tDeleted").classList.toggle("on", showDeleted); renderPage(false); };
// Undo contract (editing-surface spec, Finding 3): a within-block edit undoes through the
// FOCUSED region editor's own History; a record-level op (comment/resolve/gloss creation)
// undoes through the Store-mediated `client.undo()`/`redo()`, exactly as before this task.
const doUndo = async (): Promise<void> => {
  const ed = regions?.focusedEditor();
  if (ed) { ed.undo(); return; }
  const r = client?.undo("homepage/undo", Date.now());
  if (r && "file" in r) { await post(r.file); renderPage(false); } else flash(r ? "not undoable here" : "nothing to undo");
};
const doRedo = async (): Promise<void> => {
  const ed = regions?.focusedEditor();
  if (ed) { ed.redo(); return; }
  const r = client?.redo("homepage/redo", Date.now());
  if (r) { await post(r.file); renderPage(false); } else flash("nothing to redo");
};
$("tUndo").onclick = doUndo;
$("tRedo").onclick = doRedo;
addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
  if ((e.target as HTMLElement)?.closest?.("input, textarea")) return; // let a native field (e.g. a reply box) keep its own undo
  e.preventDefault();
  void (e.shiftKey ? doRedo() : doUndo());
});
addEventListener("resize", () => client && renderRail());
const flushForPageExit = (): void => { poster.flushForUnload(); };
addEventListener("pagehide", flushForPageExit);
addEventListener("beforeunload", flushForPageExit);

const flash = (msg: string): void => { const el = $("runhead").querySelector(".who")! as HTMLElement; const old = el.textContent; el.textContent = msg + " · "; setTimeout(() => (el.textContent = old), 1400); };

void load().then(connect);

// keep TS happy about unused imports that document the mapping's basis
void positionCount; void positionIdAt;
