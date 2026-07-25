import type { ReplyBlock, ReplyMarkSpan } from "./comments.ts";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Reply text is authored by remote peers over the wire — only allow schemes that can't execute
// script in the panel (http/https/mailto). Anything else (javascript:, data:, vbscript:, etc.)
// is a stored-XSS vector, so we drop the href and keep just the link text.
const SAFE_URL = /^(https?:|mailto:)/i;

// Wrap a single already-escaped text segment in every active mark (deterministic order:
// link outermost, then bold, italic, code — so nesting is stable).
const wrap = (escaped: string, active: readonly ReplyMarkSpan[]): string => {
  const order: Record<string, number> = { link: 0, bold: 1, italic: 2, code: 3 };
  const sorted = [...active].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));
  let out = escaped;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i]!;
    if (m.type === "bold") out = `<strong>${out}</strong>`;
    else if (m.type === "italic") out = `<em>${out}</em>`;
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
export const blockToHtml = (block: ReplyBlock): string => {
  const { text, marks } = block;
  if (marks.length === 0) return escapeHtml(text);
  const bounds = new Set<number>([0, text.length]);
  for (const m of marks) { bounds.add(Math.max(0, m.from)); bounds.add(Math.min(text.length, m.to)); }
  const points = [...bounds].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const lo = points[i]!, hi = points[i + 1]!;
    if (hi <= lo) continue;
    const active = marks.filter((m) => m.from <= lo && m.to >= hi);
    out += wrap(escapeHtml(text.slice(lo, hi)), active);
  }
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
