import { serialize, offsetOf, parsePositionId, positionCount, positionIdAt } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { renderHomepage } from "../src/render.ts";
import { Client } from "../../collab-proto/src/client-core.ts";
import { layoutRail, type Card } from "../../collab-proto/src/layout.ts";

// The newsprint surface: the homepage's own projection (render.ts, imported not forked) IS the
// collaboration view. We render it addressable (data-pos handles per block), transplant it into
// the page, and layer comments / click-to-edit / showDeleted / live SSE on top — all through the
// same record + txn transport as every other agent.

registerCommentIsland();
registerGlossIsland();
const params = new URLSearchParams(location.search);
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const AGENT = params.get("agent") ?? "julian";
const GAP = 14;

const $ = (id: string) => document.getElementById(id)!;
let client: Client | null = null;
let chrome = "";
let showDeleted = false;
let activeHandle: string | null = null;
let editing: { handle: string; area: HTMLTextAreaElement; host: HTMLElement } | null = null;
let homepageScript = "";

$("runhead").querySelector(".who")!.textContent = AGENT + " · ";

// ---- transport (same butler as every agent) --------------------------------
const post = async (file: { name: string; json: string }): Promise<void> => {
  const res = await fetch(`${BUTLER}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
  if (!res.ok && res.status !== 409) console.error("POST /txn", res.status, await res.text());
};
const asFiles = (txns: { name: string; content: unknown }[]) => txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));
const load = async (): Promise<void> => {
  const [docRes, chromeRes] = await Promise.all([fetch(`${BUTLER}/doc`), fetch("./chrome.html")]);
  chrome = await chromeRes.text();
  const body = (await docRes.json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  client = new Client(AGENT, JSON.stringify(body.base), asFiles(body.txns));
  renderPage(true);
};
const refresh = async (): Promise<void> => {
  if (!client) return;
  const body = (await (await fetch(`${BUTLER}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  if (client.integrate(asFiles(body.txns))) renderPage(false); // live remote change re-renders
};
const connect = () => { const es = new EventSource(`${BUTLER}/events`); es.addEventListener("txn", () => void refresh()); };

// ---- render + transplant ---------------------------------------------------
const renderPage = (first: boolean): void => {
  if (!client) return;
  const caret = captureCaret(); // survive a re-render of an open editor
  const full = renderHomepage(serialize(client.doc), chrome, { addressable: true, showDeleted });
  const parsed = new DOMParser().parseFromString(full, "text/html");
  if (first) {
    for (const st of parsed.querySelectorAll("style")) document.head.appendChild(st.cloneNode(true));
    homepageScript = parsed.querySelector("script")?.textContent ?? "";
  }
  $("page").innerHTML = parsed.querySelector("main")?.outerHTML ?? "";
  runHomepageScript(); // (re)draw figures + (re)bind glosses
  paintComments();
  bindBlocks();
  restoreCaret(caret);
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
const spanOf = (node: Node): HTMLElement | null =>
  (node.nodeType === 3 ? node.parentElement : (node as HTMLElement))?.closest("[data-pos]") ?? null;

// the live offset just after a block's marker (its content start), from the data-pos handle
const contentStartOf = (span: HTMLElement): number | null => {
  const off = offsetOf(client!.doc, parsePositionId(span.getAttribute("data-pos")!));
  return off === null ? null : off + 1;
};

const pointToRecordOffset = (node: Node, k: number): number | null => {
  const span = spanOf(node);
  if (!span) return null;
  const start = contentStartOf(span);
  if (start === null) return null;
  let acc = 0;
  const wk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let n = wk.nextNode(); n; n = wk.nextNode()) {
    if (n === node) return start + acc + k;
    acc += (n as Text).length;
  }
  return start + acc; // caret at block end
};

const recordOffsetToDomPoint = (offset: number): { node: Node; k: number } | null => {
  for (const span of document.querySelectorAll<HTMLElement>("#page [data-pos]")) {
    const start = contentStartOf(span);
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
  const H = new Highlight(), A = new Highlight();
  for (const t of client.threads()) {
    if (t.resolved || !t.anchor) continue; // resolved-reading policy: leaves the page
    const a = recordOffsetToDomPoint(t.anchor.from), b = recordOffsetToDomPoint(t.anchor.to);
    if (!a || !b) continue;
    const r = document.createRange();
    try { r.setStart(a.node, a.k); r.setEnd(b.node, b.k); } catch { continue; }
    (t.handle === activeHandle ? A : H).add(r);
  }
  CSS.highlights.set("comment", H);
  CSS.highlights.set("comment-active", A);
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
  const open = client.threads().filter((t) => !t.resolved && t.anchor);
  const cards: Card[] = [];
  const built = new Map<string, HTMLElement>();
  for (const t of open) {
    const slip = buildSlip(t);
    rail.appendChild(slip);
    built.set(t.handle, slip);
    const pt = recordOffsetToDomPoint(t.anchor!.from);
    let y = 0;
    if (pt) { const rr = document.createRange(); rr.setStart(pt.node, pt.k); rr.setEnd(pt.node, pt.k); y = rr.getBoundingClientRect().top + scrollY - (pageRect.top + scrollY); }
    cards.push({ id: t.handle, anchorY: Math.max(0, y), height: slip.offsetHeight, active: t.handle === activeHandle });
  }
  for (const p of layoutRail(cards, GAP)) built.get(p.id)!.style.top = `${p.y}px`;
};

const buildSlip = (t: { handle: string; anchorText: string; replies: readonly { author: string; text: string }[] }): HTMLElement => {
  const slip = document.createElement("div");
  slip.className = "slip" + (t.handle === activeHandle ? " active" : "");
  slip.onclick = () => { if (activeHandle !== t.handle) { activeHandle = t.handle; paintComments(); } };
  if (t.anchorText) { const s = document.createElement("div"); s.className = "snip"; s.textContent = t.anchorText; slip.appendChild(s); }
  for (const r of t.replies) { const d = document.createElement("div"); d.className = "reply"; const w = document.createElement("span"); w.className = "who"; w.textContent = r.author + " "; d.appendChild(w); d.appendChild(document.createTextNode(r.text)); slip.appendChild(d); }
  const input = document.createElement("input");
  input.placeholder = "reply…";
  input.onkeydown = async (e) => { if (e.key === "Enter" && input.value.trim()) { await post(client!.reply(t.handle, input.value.trim(), Date.now())); renderPage(false); } };
  slip.appendChild(input);
  const row = document.createElement("div"); row.className = "row";
  const resolve = document.createElement("button"); resolve.textContent = "resolve";
  resolve.onclick = async (e) => { e.stopPropagation(); await post(client!.resolve(t.handle, Date.now())); if (activeHandle === t.handle) activeHandle = null; renderPage(false); };
  row.appendChild(resolve); slip.appendChild(row);
  return slip;
};

// ---- selection -> comment --------------------------------------------------
const commentBtn = $("commentBtn") as HTMLButtonElement;
document.addEventListener("selectionchange", () => {
  if (editing) { commentBtn.style.display = "none"; return; }
  const sel = getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) { commentBtn.style.display = "none"; return; }
  const r = sel.getRangeAt(0);
  if (!spanOf(r.startContainer) || !$("page").contains(r.commonAncestorContainer)) { commentBtn.style.display = "none"; return; }
  const rect = r.getBoundingClientRect();
  commentBtn.style.display = "block";
  commentBtn.style.left = `${rect.left + scrollX}px`;
  commentBtn.style.top = `${rect.bottom + scrollY + 4}px`;
});
commentBtn.onclick = async () => {
  const sel = getSelection();
  if (!sel || sel.rangeCount === 0 || !client) return;
  const r = sel.getRangeAt(0);
  // clamp to a single block: both ends must resolve within one data-pos span (documented)
  if (spanOf(r.startContainer) !== spanOf(r.endContainer)) { flash("comments span one block only"); return; }
  const a = pointToRecordOffset(r.startContainer, r.startOffset);
  const b = pointToRecordOffset(r.endContainer, r.endOffset);
  if (a === null || b === null || a === b) { flash("select some text to comment"); return; }
  const [from, to] = a < b ? [a, b] : [b, a];
  const { file, handle } = client.comment(from, to, Date.now());
  activeHandle = handle;
  commentBtn.style.display = "none";
  sel.removeAllRanges();
  await post(file);
  renderPage(false);
};

// ---- click-to-edit a prose block -------------------------------------------
const EDITABLE = new Set(["h1", "subtitle", "para", "quiet", "listingcap", "tablecap", "board-card", "footer", "abstract"]);
const bindBlocks = (): void => {
  for (const span of document.querySelectorAll<HTMLElement>("#page [data-pos]")) {
    span.style.cursor = "text";
    span.onclick = (e) => {
      if (editing || getSelection()?.isCollapsed === false) return; // a selection is for commenting
      if ((e.target as HTMLElement).closest("a, .gloss")) return; // let links/glosses do their thing
      startEdit(span);
    };
  }
};

const blockText = (span: HTMLElement): string => span.textContent ?? "";

const startEdit = (span: HTMLElement): void => {
  if (!client) return;
  const handle = span.getAttribute("data-pos")!;
  const area = document.createElement("textarea");
  area.className = "editing";
  area.value = blockText(span);
  const cs = getComputedStyle(span);
  area.style.font = cs.font; area.style.color = cs.color;
  span.style.display = "none";
  span.parentElement!.insertBefore(area, span);
  editing = { handle, area, host: span };
  const fit = () => { area.style.height = "auto"; area.style.height = area.scrollHeight + "px"; };
  area.oninput = fit; fit(); area.focus();
  area.onkeydown = async (e) => {
    if (e.key === "Escape") { cancelEdit(); }
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); await saveEdit(); }
  };
};
const cancelEdit = (): void => { if (!editing) return; editing.area.remove(); editing.host.style.display = ""; editing = null; };
const saveEdit = async (): Promise<void> => {
  if (!editing || !client) return;
  const { handle, area, host } = editing;
  const next = area.value;
  const prev = blockText(host);
  editing = null; area.remove(); host.style.display = "";
  if (next === prev) return;
  // replace the block's whole text: delete its content range, insert the new text (one txn)
  const start = contentStartOf(host);
  if (start === null) return;
  const file = client.replaceBlockText(start, prev, next, Date.now());
  await post(file);
  renderPage(false);
};

// ---- caret survival across a re-render (remote change lands elsewhere) ------
const captureCaret = (): { handle: string; pos: number } | null => {
  if (!editing) return null;
  return { handle: editing.handle, pos: editing.area.selectionStart };
};
const restoreCaret = (c: { handle: string; pos: number } | null): void => {
  if (!c) return;
  const span = document.querySelector<HTMLElement>(`#page [data-pos="${cssEscape(c.handle)}"]`);
  if (span) { startEdit(span); if (editing) { editing.area.selectionStart = editing.area.selectionEnd = Math.min(c.pos, editing.area.value.length); } }
};

// ---- runhead controls ------------------------------------------------------
$("tDeleted").onclick = () => { showDeleted = !showDeleted; $("tDeleted").classList.toggle("on", showDeleted); renderPage(false); };
$("tUndo").onclick = async () => { const r = client?.undo(Date.now()); if (r && "file" in r) { await post(r.file); renderPage(false); } else flash(r ? "not undoable here" : "nothing to undo"); };
$("tRedo").onclick = async () => { const r = client?.redo(Date.now()); if (r) { await post(r.file); renderPage(false); } else flash("nothing to redo"); };
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !editing) { e.preventDefault(); (e.shiftKey ? $("tRedo") : $("tUndo")).click(); }
});
addEventListener("resize", () => client && renderRail());

const flash = (msg: string): void => { const el = $("runhead").querySelector(".who")! as HTMLElement; const old = el.textContent; el.textContent = msg + " · "; setTimeout(() => (el.textContent = old), 1400); };
const cssEscape = (s: string) => s.replace(/["\\]/g, "\\$&");

void load().then(connect);

// keep TS happy about unused imports that document the mapping's basis
void positionCount; void positionIdAt;
