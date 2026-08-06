// tools/newsprint/web/reactions.ts
//
// A COPY of tools/homepage/web/panel.ts's `reactionRow` + `PICKER` (itself ported from
// seam-demo.ts), and deliberately a copy rather than an extraction.
//
// WHY NOT EXTRACT. panel.ts's version is bound to the homepage: it takes `PanelHandlers`, and
// its call sites are gated on that surface's affordance matrix (`a.affordances.react`). A
// shared module would drag `tools/homepage`'s types into `tools/newsprint` and couple two
// surfaces ADR 023 separated on purpose -- homepage folds peer transactions in ARRIVAL order
// and retires at Revision 4; newsprint derives from the Store. Thirty duplicated lines is the
// cheaper debt, and it is the kind that stays cheap.
//
// IF THIS DRIFTS FROM panel.ts, THAT IS ALLOWED. They answer to different surfaces now. Do not
// "resync" them by extracting a shared module without re-checking the coupling above.
import type { ReactionSummary } from "@zettel/island-comment";

export const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"] as const;

/** `value` is the state to move TO: true adds the reaction, false retracts it. */
export type OnReact = (target: string, emoji: string, value: boolean) => void;

export const reactionRow = (
  agent: string,
  target: string,
  summaries: readonly ReactionSummary[],
  onReact: OnReact,
): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";

  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.type = "button";
    // `mine` is not decoration: "two people reacted" and "two people including me reacted"
    // are different claims, and this class is the only thing carrying the difference.
    chip.className = "chip" + (s.agents.includes(agent) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    // stopPropagation because this row lives inside a clickable turn -- reacting must not
    // also open or close the thread around it.
    chip.onclick = (e) => {
      e.stopPropagation();
      onReact(target, s.emoji, !s.agents.includes(agent));
    };
    row.appendChild(chip);
  }

  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "chip ghost";
  plus.textContent = "＋";
  plus.setAttribute("aria-label", "add a reaction");
  const tray = document.createElement("span");
  tray.className = "rx-tray";
  tray.hidden = true;

  for (const emoji of PICKER) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = emoji;
    // The tray and the chips are two doors onto ONE toggle: picking an emoji already given
    // retracts it rather than adding a second.
    b.onclick = (e) => {
      e.stopPropagation();
      const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(agent) ?? false;
      onReact(target, emoji, !present);
    };
    tray.appendChild(b);
  }

  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.append(plus, tray);
  row.appendChild(add);
  return row;
};
