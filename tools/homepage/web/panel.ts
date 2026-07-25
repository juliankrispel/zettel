import { parsePositionId } from "@zettel/model";
import type { ReactionSummary } from "@zettel/island-comment";
import { blockToHtml, type Annotation } from "@zettel/marginalia";

// Pulled out of main.ts (mirrors rail.ts's own extraction) so the panel drawer's BODY is a
// pure, DOM-only function main.ts can wire up to its own client/post/renderPage state via
// callbacks -- and a test file can exercise it headless with a hand-built Annotation, no
// `client`/`post`/`renderPage` import here. Ports seam-demo.ts's `renderPanel` body (Tasks
// 4-6 of the 3a panel plan) — reactionRow/PICKER moved verbatim; the resolve+retract row and
// the gloss branch are new (seam-demo predates the gloss annotation type).

export interface PanelHandlers {
  readonly onReply: (text: string) => void;
  readonly onResolve: () => void;
  readonly onRetract: () => void;
  readonly onReact: (target: string, emoji: string, value: boolean) => void;
}

export interface PanelOpts {
  readonly agent: string;
  readonly replyTimes: ReadonlyMap<string, number>;
}

// A reply's claimed time is keyed "<agent>:<counter>" in `replyTimes` (see
// `@zettel/marginalia`'s `timesFromEnvelopes`) — the reply block marker's minting id,
// serialized-then-reparsed back to its parts (mirrors seam-demo.ts's own `replyKey`).
const replyKey = (handle: string): string => {
  const id = parsePositionId(handle);
  return `${id.agent}:${id.counter}`;
};

// ---- reactions (ported verbatim from seam-demo.ts:282-306, rewired to a callback) ---------

const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"];

const reactionRow = (
  agent: string, target: string, summaries: readonly ReactionSummary[], onReact: PanelHandlers["onReact"],
): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";
  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.className = "chip" + (s.agents.includes(agent) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    chip.onclick = (e) => { e.stopPropagation(); onReact(target, s.emoji, !s.agents.includes(agent)); };
    row.appendChild(chip);
  }
  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button"); plus.className = "chip ghost"; plus.textContent = "＋";
  const tray = document.createElement("span"); tray.className = "rx-tray"; tray.hidden = true;
  for (const emoji of PICKER) {
    const b = document.createElement("button"); b.className = "chip"; b.textContent = emoji;
    b.onclick = (e) => {
      e.stopPropagation();
      const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(agent) ?? false;
      onReact(target, emoji, !present);
    };
    tray.appendChild(b);
  }
  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.appendChild(plus); add.appendChild(tray); row.appendChild(add);
  return row;
};

// ---- panel body -----------------------------------------------------------------------

// Build the panel's full body content from an Annotation, gated on `a.type`/`a.affordances`
// (the affordance matrix, @zettel/marginalia) — NOT field-sniffing. This is the FULL
// actionable surface for the annotation (the rail slip is now just a compact opener):
//
// COMMENT: excerpt (orphan-styled when anchorText === "") · thread reaction row (target =
// thread handle) · replies (author · time · blockToHtml(block) per block, plus a per-reply
// reaction row, target = reply handle; deleted replies show "retracted by <agent>" struck-
// through) · a reply input · a row with resolve + retract buttons.
// GLOSS: excerpt · the gloss body READ-ONLY (div.panel-body) · a retract button. NO reply
// input, NO reaction row — affordances("gloss").reply === false && .react === false.
export const buildPanelBody = (a: Annotation, opts: PanelOpts, handlers: PanelHandlers): HTMLElement => {
  const body = document.createElement("div");

  const excerpt = document.createElement("div");
  excerpt.className = "panel-excerpt" + (a.anchorText ? "" : " orphan");
  excerpt.textContent = a.anchorText || (a.type === "comment" ? "(commented text deleted)" : "(glossed text deleted)");
  body.appendChild(excerpt);

  if (a.type === "gloss") {
    const glossBody = document.createElement("div");
    glossBody.className = "panel-body";
    glossBody.textContent = a.bodyText;
    body.appendChild(glossBody);
    if (a.affordances.retract) body.appendChild(retractRow(handlers.onRetract));
    return body;
  }

  if (a.affordances.react) body.appendChild(reactionRow(opts.agent, a.handle, a.reactions, handlers.onReact));

  // Replies: author · claimed-time (or "retracted by <agent>" if deleted, under showDeleted),
  // each block rendered via `blockToHtml` — SAFE escaped HTML, assigned to innerHTML directly
  // (text + href are already escaped there; do NOT re-escape or use textContent).
  for (const r of a.replies) {
    const box = document.createElement("div");
    box.className = "panel-reply" + (r.deleted ? " deleted" : "");
    const meta = document.createElement("div");
    meta.className = "panel-meta";
    const t = opts.replyTimes.get(replyKey(r.handle));
    meta.textContent = r.deleted
      ? `${r.author} · retracted by ${r.deletedBy ?? "?"}`
      : t ? `${r.author} · ${new Date(t).toLocaleString()}` : r.author;
    box.appendChild(meta);
    for (const b of r.blocks) {
      const p = document.createElement("p");
      p.className = "panel-para";
      p.innerHTML = blockToHtml(b);
      box.appendChild(p);
    }
    if (a.affordances.react) box.appendChild(reactionRow(opts.agent, r.handle, r.reactions, handlers.onReact));
    body.appendChild(box);
  }

  if (a.affordances.reply) {
    const input = document.createElement("input");
    input.placeholder = "reply…";
    input.onkeydown = (e) => {
      if (e.key === "Enter" && input.value.trim()) { handlers.onReply(input.value.trim()); input.value = ""; }
    };
    body.appendChild(input);
  }

  if (a.affordances.resolve || a.affordances.retract) {
    const row = document.createElement("div");
    row.className = "row";
    if (a.affordances.resolve) {
      const resolve = document.createElement("button");
      resolve.textContent = "resolve";
      resolve.onclick = (e) => { e.stopPropagation(); handlers.onResolve(); };
      row.appendChild(resolve);
    }
    if (a.affordances.retract) {
      const retract = document.createElement("button");
      retract.textContent = "retract";
      retract.onclick = (e) => { e.stopPropagation(); handlers.onRetract(); };
      row.appendChild(retract);
    }
    body.appendChild(row);
  }
  return body;
};

const retractRow = (onRetract: () => void): HTMLElement => {
  const row = document.createElement("div");
  row.className = "row";
  const retract = document.createElement("button");
  retract.textContent = "retract";
  retract.onclick = (e) => { e.stopPropagation(); onRetract(); };
  row.appendChild(retract);
  return row;
};
