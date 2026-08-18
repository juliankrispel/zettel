import type { ReplyBlock, ReplyMarkSpan, ReplyListFamily } from "./comments.js";
import { REPLY_LIST_FAMILY } from "./comments.js";
import { agentColor } from "./agent-color.js";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface BlockRenderOpts {
  // The seat whose tab is doing the reading, if any. A package cannot reach up for it, so it
  // arrives as a parameter; absent (a CLI render, a gate, a static export) means no chip is
  // marked as self, which is the correct rendering for a surface with no reading seat.
  readonly selfSeat?: string;
}

// A mention chip: the seat's own colour (colour IS the agent), `data-seat` for anything that
// wants to act on it, and `data-self` only when it names the reading seat — the quiet
// self-emphasis the roster's self square established, never a fill.
const chipHtml = (seat: string, self: boolean): string =>
  `<span class="mention"${self ? ` data-self="true"` : ""} data-seat="${escapeHtml(seat)}" style="color: ${agentColor(seat)}">@${escapeHtml(seat)}</span>`;

// Reply text is authored by remote peers over the wire — only allow schemes that can't execute
// script in the panel (http/https/mailto). Anything else (javascript:, data:, vbscript:, etc.)
// is a stored-XSS vector, so we drop the href and keep just the link text.
const SAFE_URL = /^(https?:|mailto:)/i;

// Wrap a single already-escaped text segment in every active mark (deterministic order:
// link outermost, then bold, italic, underline, strikethrough, code — so nesting is stable).
const wrap = (escaped: string, active: readonly ReplyMarkSpan[]): string => {
  const order: Record<string, number> = {
    link: 0, bold: 1, italic: 2, underline: 3, strikethrough: 4, code: 5,
  };
  const sorted = [...active].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));
  let out = escaped;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i]!;
    if (m.type === "bold") out = `<strong>${out}</strong>`;
    else if (m.type === "italic") out = `<em>${out}</em>`;
    else if (m.type === "underline") out = `<u>${out}</u>`;
    else if (m.type === "strikethrough") out = `<s>${out}</s>`;
    else if (m.type === "code") out = `<code class="z-code-inline">${out}</code>`;
    else if (m.type === "link") {
      const href = String(m.value ?? "").trim();
      out = SAFE_URL.test(href)
        ? `<a href="${escapeHtml(href)}" rel="noopener" target="_blank">${out}</a>`
        : out; // unsafe/unknown scheme → keep text, drop href
    }
    // unknown mark type → rendered as plain text (open vocabulary: readers interpret what they know)
  }
  return out;
};

// Render a reply block to HTML by splitting the text at every mark boundary and wrapping each
// segment in the marks active over it. Boundaries = the sorted unique set of every mark from/to.
export const blockToHtml = (block: ReplyBlock, opts?: BlockRenderOpts): string => {
  const { text, marks } = block;
  const objects = block.objects ?? [];
  if (marks.length === 0 && objects.length === 0) return escapeHtml(text);
  const seatAt = new Map(objects.map((o) => [o.offset, o.seat]));
  const contentLength = text.length + objects.length;
  const bounds = new Set<number>([0, contentLength]);
  for (const m of marks) { bounds.add(Math.max(0, m.from)); bounds.add(Math.min(contentLength, m.to)); }
  // Every object is its own segment, so a chip is never merged into a neighbouring text run.
  for (const o of objects) { bounds.add(o.offset); bounds.add(o.offset + 1); }
  const points = [...bounds].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const lo = points[i]!, hi = points[i + 1]!;
    if (hi <= lo) continue;
    const active = marks.filter((m) => m.from <= lo && m.to >= hi);
    const seat = seatAt.get(lo);
    // A segment that IS an object renders as its chip. Text contains characters only, so map
    // content offsets back to plain offsets by subtracting earlier objects.
    if (seat !== undefined && hi === lo + 1) { out += wrap(chipHtml(seat, seat === opts?.selfSeat), active); continue; }
    const plainLo = lo - objects.filter((object) => object.offset < lo).length;
    const plainHi = hi - objects.filter((object) => object.offset < hi).length;
    out += wrap(escapeHtml(text.slice(plainLo, plainHi)), active);
  }
  return out;
};

// `blockToHtml` renders one block's INLINE content only; every call site used to pick its own
// block-level wrapper (`<p class="turn-body">`), which meant three call sites each reimplemented
// one fact and none of them could ever group consecutive `list-item` blocks into a single `<ul>`
// (grouping is a fold over the sequence, not a per-block map). `blocksToHtml` owns both: the
// wrapper choice AND the list grouping. `blockToHtml`'s contract is unchanged by this — it still
// renders inline content only, with the same escaping/`javascript:`-drop guarantees relied on by
// every innerHTML assignment downstream.
// The HTML SPELLING of a list family, and nothing else — which kinds belong to which family is
// `REPLY_LIST_FAMILY` (comments.ts) is the one partition of reply list kinds; this map is only
// the two tag names it renders as.
const LIST_TAG: Readonly<Record<ReplyListFamily, "ul" | "ol">> = { bullet: "ul", ordered: "ol" };

export const blocksToHtml = (blocks: readonly ReplyBlock[], opts?: BlockRenderOpts): string => {
  let out = "";
  let open: "ul" | "ol" | null = null;
  const close = () => { if (open !== null) { out += `</${open}>`; open = null; } };
  for (const b of blocks) {
    const family = REPLY_LIST_FAMILY[b.kind];
    if (family !== null) {
      const tag = LIST_TAG[family];
      if (open !== tag) { close(); out += `<${tag}>`; open = tag; }
      const box = b.kind === "task-list-item"
        ? `<input type="checkbox" disabled${b.checked === true ? " checked" : ""}> ` : "";
      out += `<li>${box}${blockToHtml(b, opts)}</li>`;
      continue;
    }
    close();
    if (b.kind === "blockquote") { out += `<blockquote class="turn-body">${blockToHtml(b, opts)}</blockquote>`; continue; }
    if (b.kind === "code") {
      // A fenced block's text is escaped DIRECTLY rather than passed through `blockToHtml`:
      // code content must render its characters literally, and inline marks inside a fence
      // (bold/italic/link/mentions) are not meaningful. `lang` reaches a class attribute, so
      // it is escaped too -- it is peer-authored data, same as reply text.
      const cls = b.lang === undefined ? "" : ` class="language-${escapeHtml(b.lang)}"`;
      out += `<pre class="turn-body"><code${cls}>${escapeHtml(b.text)}</code></pre>`;
      continue;
    }
    out += `<p class="turn-body">${blockToHtml(b, opts)}</p>`;
  }
  close();
  return out;
};

// A reply's claimed time lives in its txn ENVELOPE (wire metadata), not the record. Map every
// counter an envelope's range covers to that envelope's time, so a reply handle ("agent:counter")
// resolves to the time of the txn that minted it. Range token is "from" or "from-to".
export const timesFromEnvelopes = (
  envelopes: readonly { agent: string; range: string; time?: number }[],
): Map<string, number> => {
  const out = new Map<string, number>();
  for (const e of envelopes) {
    if (e.time === undefined) continue;
    const [a, b] = e.range.split("-");
    const from = Number(a), to = b === undefined ? from : Number(b);
    for (let c = from; c <= to; c++) out.set(`${e.agent}:${c}`, e.time);
  }
  return out;
};
