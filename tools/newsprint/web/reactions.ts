// tools/newsprint/web/reactions.ts
//
// Descended from the retired homepage panel's `reactionRow` + `PICKER` (itself ported from
// seam-demo.ts). Newsprint owns the maintained implementation now.
//
// The duplicate ceased to be debt when the homepage tool retired. Do not reconstruct a shared
// module around an implementation that no longer exists.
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
