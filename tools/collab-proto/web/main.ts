import { registerCommentIsland } from "@zettel/island-comment";
import type { Doc } from "@zettel/model";
import { Client } from "../src/client-core.ts";
import type { TxnFile } from "../src/doc-dir.ts";
import { layoutRail, type Card, type Thread } from "@zettel/marginalia";
import { replyWithDoor, resolveWithDoor, insertTextWithDoor, deleteRangeWithDoor, commentWithDoor } from "./doors.ts";

// The browser client — rung 2 of the fallback ladder. @zettel/editor's mount exposes no
// transaction observation or external application, so this page owns the doc + transaction
// pipeline via the headless `Client` (client-core.ts) and renders the projection itself.
// Prose editing is deliberately minimal (insertText + backspace); the collaboration and
// comment mechanics are the point. Reply editing over the thread's body slot is a plain
// input emitting a path op — the later upgrade is a nested editable binding (table-cell
// machinery), out of scope here.

registerCommentIsland();

const params = new URLSearchParams(location.search);
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const AGENT = params.get("agent") ?? "julian";
const GAP = 12;

const $ = (id: string) => document.getElementById(id)!;
$("agent").textContent = AGENT;

let client: Client | null = null;
let activeHandle: string | null = null;

// ---- butler transport ------------------------------------------------------

const post = async (file: TxnFile): Promise<void> => {
  const res = await fetch(`${BUTLER}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
  if (!res.ok && res.status !== 409) console.error("POST /txn failed", res.status, await res.text());
};

const asFiles = (txns: { name: string; content: unknown }[]): TxnFile[] =>
  txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));

const load = async (): Promise<void> => {
  const res = await fetch(`${BUTLER}/doc`);
  if (!res.ok) { setStatus(`no doc (${res.status})`, false); return; }
  const body = (await res.json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  client = new Client(AGENT, JSON.stringify(body.base), asFiles(body.txns));
  render();
  setStatus("live", true);
};

const refresh = async (): Promise<void> => {
  if (!client) return;
  const res = await fetch(`${BUTLER}/txns`);
  if (!res.ok) return;
  const body = (await res.json()) as { txns: { name: string; content: unknown }[] };
  if (client.integrate(asFiles(body.txns))) render();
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

// ---- doc walk --------------------------------------------------------------

interface Block { key: string; type: string; contentStart: number; text: string; marginalia: boolean }

const walk = (doc: Doc): Block[] => {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  let offset = 0;
  let inMargin = false;
  for (const r of doc.store.runs()) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (cur) blocks.push(cur);
      if (r.markerType === "marginalia") inMargin = true;
      cur = { key: `${r.id.agent}:${r.id.counter}`, type: r.markerType, contentStart: offset + 1, text: "", marginalia: inMargin };
      offset += 1;
      continue;
    }
    if (r.kind === "text") { if (cur) cur.text += r.text; offset += r.text.length; continue; }
    offset += 1; // island / inline-object
  }
  if (cur) blocks.push(cur);
  return blocks;
};

// ---- rendering -------------------------------------------------------------

const CLASS: Record<string, string> = {
  heading: "z-heading1", paragraph: "z-paragraph", "list-item": "z-list-item",
  code: "z-code", blockquote: "z-paragraph",
};

// Render a block's text into `el`, wrapping comment-marked sub-ranges (given as local
// [from,to) offsets → handle) in <span class="comment">.
const renderText = (el: HTMLElement, text: string, marks: { from: number; to: number; handle: string }[]): void => {
  const sorted = [...marks].sort((a, b) => a.from - b.from);
  let i = 0;
  for (const m of sorted) {
    const from = Math.max(0, m.from), to = Math.min(text.length, m.to);
    if (to <= from) continue;
    if (from > i) el.appendChild(document.createTextNode(text.slice(i, from)));
    const span = document.createElement("span");
    span.className = "comment" + (m.handle === activeHandle ? " active" : "");
    span.dataset["handle"] = m.handle;
    span.textContent = text.slice(from, to);
    span.onclick = () => { activeHandle = m.handle; render(); };
    el.appendChild(span);
    i = to;
  }
  if (i < text.length) el.appendChild(document.createTextNode(text.slice(i)));
  if (text.length === 0) el.appendChild(document.createTextNode(""));
};

const render = (): void => {
  if (!client) return;
  const doc = client.doc;
  const blocks = walk(doc);
  const threads = client.threads();

  const docEl = $("doc");
  docEl.innerHTML = "";
  docEl.setAttribute("contenteditable", "true");

  // prose blocks (everything before the marginalia region)
  for (const b of blocks) {
    if (b.marginalia) continue;
    const el = document.createElement("div");
    el.className = CLASS[b.type] ?? "z-paragraph";
    el.dataset["start"] = String(b.contentStart);
    // Resolved-reading policy: a resolved thread leaves the page (no highlight, no rail card)
    // — but its comment mark stays in the record forever. Join mark->thread by handle (done
    // by readThreads) and skip resolved. Un-resolving (setResolved false) brings both back.
    const local = threads
      .filter((t) => t.anchor && !t.resolved)
      .map((t) => ({ from: t.anchor!.from - b.contentStart, to: t.anchor!.to - b.contentStart, handle: t.handle }))
      .filter((m) => m.to > 0 && m.from < b.text.length);
    renderText(el, b.text, local);
    docEl.appendChild(el);
  }

  renderRail(threads);
  renderAppendix(threads);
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
  const open = threads.filter((t) => !t.resolved);
  const railTop = rail.getBoundingClientRect().top;

  // anchorY from each thread's highlight span (fallback: stack from 0)
  const cards: Card[] = [];
  const built = new Map<string, HTMLElement>();
  for (const t of open) {
    const card = buildCard(t);
    rail.appendChild(card); // append to measure height
    built.set(t.handle, card);
    const span = document.querySelector<HTMLElement>(`.comment[data-handle="${cssEscape(t.handle)}"]`);
    const anchorY = span ? span.getBoundingClientRect().top - railTop : 0;
    cards.push({ id: t.handle, anchorY: Math.max(0, anchorY), height: card.offsetHeight, active: t.handle === activeHandle });
  }
  for (const p of layoutRail(cards, GAP)) {
    const el = built.get(p.id)!;
    el.style.top = `${p.y}px`;
  }
};

const buildCard = (t: Thread): HTMLElement => {
  const card = document.createElement("div");
  card.className = "card" + (t.handle === activeHandle ? " active" : "");
  card.onclick = () => { if (activeHandle !== t.handle) { activeHandle = t.handle; render(); } };

  if (t.anchorText) {
    const snip = document.createElement("div");
    snip.className = "snip";
    snip.textContent = t.anchorText;
    card.appendChild(snip);
  }
  for (const r of t.replies) {
    const d = document.createElement("div");
    d.className = "reply";
    d.innerHTML = `<span class="who">${escapeHtml(r.author)}</span> `;
    d.appendChild(document.createTextNode(r.text));
    card.appendChild(d);
  }
  const input = document.createElement("input");
  input.placeholder = "Reply…";
  input.onkeydown = async (e) => {
    if (e.key === "Enter" && input.value.trim()) {
      const file = replyWithDoor(client!, t.handle, input.value.trim(), Date.now());
      await post(file); render();
    }
  };
  card.appendChild(input);

  const row = document.createElement("div");
  row.className = "row";
  const resolve = document.createElement("button");
  resolve.textContent = "Resolve";
  resolve.onclick = async (e) => { e.stopPropagation(); const f = resolveWithDoor(client!, t.handle, Date.now()); await post(f); render(); };
  row.appendChild(resolve);
  card.appendChild(row);
  return card;
};

// ---- editing (minimal: insertText + backspace) -----------------------------

const blockOfNode = (node: Node): HTMLElement | null => {
  let el: Node | null = node;
  while (el && !(el instanceof HTMLElement && el.dataset["start"] !== undefined)) el = el.parentNode;
  return el as HTMLElement | null;
};

// Map a DOM point (node, k) to a doc offset via the enclosing [data-start] block.
const pointToOffset = (node: Node, k: number): number | null => {
  const block = blockOfNode(node);
  if (!block) return null;
  const start = Number(block.dataset["start"]);
  let acc = 0;
  const wk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = wk.nextNode(); n; n = wk.nextNode()) {
    if (n === node) return start + acc + k;
    acc += (n as Text).length;
  }
  return start + acc; // caret at block end
};

const caretOffset = (): number | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  return pointToOffset(r.startContainer, r.startOffset);
};

// Place the caret at a doc offset by finding the block whose range covers it.
const setCaret = (offset: number): void => {
  for (const block of $("doc").querySelectorAll<HTMLElement>("[data-start]")) {
    const start = Number(block.dataset["start"]);
    const len = block.textContent!.length;
    if (offset < start || offset > start + len) continue;
    let acc = 0;
    const wk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = wk.nextNode(); n; n = wk.nextNode()) {
      const t = n as Text;
      if (start + acc + t.length >= offset) {
        const sel = window.getSelection()!;
        const rng = document.createRange();
        rng.setStart(t, offset - start - acc);
        rng.collapse(true);
        sel.removeAllRanges(); sel.addRange(rng);
        return;
      }
      acc += t.length;
    }
    return;
  }
};

$("doc").addEventListener("beforeinput", (ev) => {
  const e = ev as InputEvent;
  if (!client) return;
  const off = caretOffset();
  if (off === null) return;
  if (e.inputType === "insertText" && e.data) {
    e.preventDefault();
    void post(insertTextWithDoor(client, off, e.data, Date.now())).then(() => { render(); setCaret(off + e.data!.length); });
  } else if (e.inputType === "deleteContentBackward" && off > 0) {
    e.preventDefault();
    void post(deleteRangeWithDoor(client, off - 1, 1, Date.now())).then(() => { render(); setCaret(off - 1); });
  } else {
    e.preventDefault(); // other input kinds are out of scope for this prototype surface
  }
});

// ---- commenting ------------------------------------------------------------

const commentBtn = $("commentBtn") as HTMLButtonElement;
document.addEventListener("selectionchange", () => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !client) { commentBtn.style.display = "none"; return; }
  const r = sel.getRangeAt(0);
  if (!$("doc").contains(r.commonAncestorContainer)) { commentBtn.style.display = "none"; return; }
  const rect = r.getBoundingClientRect();
  commentBtn.style.display = "block";
  commentBtn.style.left = `${rect.left + window.scrollX}px`;
  commentBtn.style.top = `${rect.bottom + window.scrollY + 4}px`;
});

commentBtn.onclick = async () => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !client) return;
  const r = sel.getRangeAt(0);
  const a = pointToOffset(r.startContainer, r.startOffset);
  const b = pointToOffset(r.endContainer, r.endOffset);
  if (a === null || b === null || a === b) return;
  const [from, to] = a < b ? [a, b] : [b, a];
  const { file, handle } = commentWithDoor(client, from, to, Date.now());
  activeHandle = handle;
  commentBtn.style.display = "none";
  await post(file);
  render();
};

// ---- utils -----------------------------------------------------------------

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const cssEscape = (s: string) => s.replace(/["\\]/g, "\\$&");

// ---- go --------------------------------------------------------------------

void load().then(connect);
window.addEventListener("resize", () => client && render());
