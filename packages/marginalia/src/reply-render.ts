import { isImageWidth, fileCardHtml } from "@zettel/island-figure";
import type { ReplyBlock, ReplyMarkSpan, ReplyListFamily } from "./comments.js";
import { REPLY_LIST_FAMILY, isReplyImageAsset } from "./comments.js";
import { agentColor } from "./agent-color.js";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface BlockRenderOpts {
  // The seat whose tab is doing the reading, if any. A package cannot reach up for it, so it
  // arrives as a parameter; absent (a CLI render, a gate, a static export) means no chip is
  // marked as self, which is the correct rendering for a surface with no reading seat.
  readonly selfSeat?: string;
  // margin-questions Task 8 (spec §5): DECIDED-ness and slate drift are THREAD-level facts
  // (Task 2's `questionCardOf` folds a turn's own blocks together with the rulings branched
  // onto it -- a single block, or even one turn's own blocks in isolation, cannot see that) --
  // `blocksToHtml` cannot derive either on its own, so both arrive here as an optional bag. Kept
  // optional so every existing call site (reply-render.test.ts, the CLI's own text renderer,
  // etc.) keeps compiling unchanged. `decided` retires every `Choose` tap on THIS turn's
  // `option` rows (spec §4: a decided card stops offering taps). `rulingQuoteMismatch` draws
  // the honesty notice on THIS turn's `ruling` block, and ONLY makes sense when the caller has
  // already established this reply IS the fold's own decided ruling (`decided.rulingHandle ===
  // reply.handle`) whose quote no longer matches the current slate (spec §4, "the quote
  // outranks the ordinal" -- never a silent re-resolution against the slate).
  readonly decided?: boolean;
  readonly rulingQuoteMismatch?: boolean;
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
  // 0-based over the option blocks encountered so far IN THIS CALL -- one call renders one
  // turn's blocks (spec §2: "a turn is one point"), and the ordinal is the address `zettel_rule`
  // and Task 9's tap both use to name an option, so it must count every `option` block in
  // document order, never reset by an intervening list/paragraph.
  let optionOrdinal = 0;
  const close = () => { if (open !== null) { out += `</${open}>`; open = null; } };
  for (const b of blocks) {
    const family = REPLY_LIST_FAMILY[b.kind];
    if (family != null) {
      const tag = LIST_TAG[family];
      if (open !== tag) { close(); out += `<${tag}>`; open = tag; }
      const box = b.kind === "task-list-item"
        ? `<input type="checkbox" disabled${b.checked === true ? " checked" : ""}> ` : "";
      out += `<li>${box}${blockToHtml(b, opts)}</li>`;
      continue;
    }
    close();
    // margin-questions Task 8 (spec §5): the DOM contract Task 9's click delegation targets.
    // `question` gets no special wrapper here ("the turn's container gains nothing" -- brief) --
    // it falls through to the plain `<p class="turn-body">` below, same as any paragraph.
    if (b.kind === "option") {
      const ordinal = optionOrdinal++;
      const recommended = b.recommended === true
        ? `<span class="margin-option-recommended">Recommended</span>` : "";
      // Decided retires the tap -- a decided card no longer offers one (spec §4).
      const tap = opts?.decided === true ? "" :
        `<button type="button" class="margin-option-tap" data-margin-option-tap="${ordinal}">Choose</button>`;
      out += `<div class="margin-option" data-margin-option="${ordinal}">${blockToHtml(b, opts)}${recommended}${tap}</div>`;
      continue;
    }
    if (b.kind === "ruling") {
      // The quote outranks the ordinal (spec §4): render straight from this block's own quoted
      // text, always. The drift notice is testimony about whether that quote still matches the
      // slate -- the caller's fact (Task 2's `questionCardOf`), never re-derived here.
      //
      // `objects` STRIPPED here, deliberately (Task 9) -- mirrors the CLI's own documented
      // decision for the identical block (tools/zettel-cli/src/reply-blocks.ts's `renderReplyBlocks`,
      // the "ruling" case's own comment): the mint (`zettel_rule`'s reply-grain arm, and this
      // package's browser tap writer) carries an inline object at offset 0 purely to SUMMON the
      // asker (spec §4, "the summon is the branch") -- it is not part of the testimony, and
      // `questionCardOf`'s own `quote` (question-card.ts) already reads `block.text`, which never
      // includes it either. Rendering it inline here would show a reader `ruled: "@cc/askerWait a
      // week"` for what both the fold and the CLI agree is testimony reading `ruled: "Wait a
      // week"`. `marks` are kept (a ruling's quote could in principle carry inline formatting);
      // only `objects` is dropped.
      const quoteBlock: ReplyBlock = { ...b, objects: [] };
      const drift = opts?.rulingQuoteMismatch === true
        ? `<span class="margin-ruling-drift">the options have since changed</span>` : "";
      out += `<div class="margin-ruling">ruled: "${blockToHtml(quoteBlock, opts)}"</div>${drift}`;
      continue;
    }
    if (b.kind === "heading" || b.kind === "heading-2" || b.kind === "heading-3") {
      const tag = b.kind === "heading" ? "h1" : b.kind === "heading-2" ? "h2" : "h3";
      out += `<${tag} class="turn-body">${blockToHtml(b, opts)}</${tag}>`;
      continue;
    }
    if (b.kind === "file") { out += `<div class="turn-body file-element">${fileCardHtml(b)}</div>`; continue; }
    if (b.kind === "image") {
      const media = isReplyImageAsset(b.asset)
        ? `<img src="${b.asset}" alt="${escapeHtml(b.alt ?? "")}" loading="lazy" style="display:block;max-width:100%;height:auto${isImageWidth(b.width) ? `;width:${b.width}px` : ""}"><span class="reply-image-error" hidden>Image unavailable: ${escapeHtml(b.asset)}</span>`
        : `<span class="reply-image-error">Image unavailable: invalid asset reference</span>`;
      out += `<figure class="turn-body reply-image" style="margin-inline:0;max-width:100%"><div class="fig-media">${media}</div>${b.caption === undefined ? "" : `<figcaption>${blocksToHtml(b.caption, opts)}</figcaption>`}</figure>`;
      continue;
    }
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
