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
import { h, render } from "preact";
import {
  PICKER,
  ReactionRowContents,
  type OnReact,
} from "./reactions-view.tsx";

export { PICKER, type OnReact } from "./reactions-view.tsx";

export const reactionRow = (
  agent: string,
  target: string,
  summaries: readonly ReactionSummary[],
  onReact: OnReact,
): HTMLElement => {
  // Compatibility mount for callers that need an HTMLElement. Product conversation UI uses
  // <ReactionRow> directly; this adapter keeps the small standalone Interface synchronous.
  const row = document.createElement("div");
  row.className = "rx-row";
  render(h(ReactionRowContents, { agent, target, summaries, onReact }), row);
  return row;
};
