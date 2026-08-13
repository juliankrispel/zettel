// The strip Adapter keeps the existing synchronous render Interface. Its entire view and local
// hover/focus state live in Preact; the pure keyboard and label tables stay framework-free.
import type { Tick } from "@zettel/marginalia";
import { h, render } from "preact";
import type { StripHandlers } from "./scrub-strip-model.ts";
import { ScrubStripView } from "./scrub-strip-view.tsx";

export {
  slipTextFor,
  type SlipDetail,
  type StripHandlers,
} from "./scrub-strip-model.ts";

export const renderStrip = (
  into: HTMLElement,
  ticks: readonly Tick[],
  position: number,
  handlers: StripHandlers,
): void => {
  const followFocusedTick = document.activeElement instanceof HTMLElement
    && into.contains(document.activeElement)
    && document.activeElement.hasAttribute("data-tick");
  render(h(ScrubStripView, { ticks, position, handlers, followFocusedTick }), into);
};

export const clearStrip = (into: HTMLElement): void => render(null, into);

export type ScrubKeyIntent = { kind: "step"; delta: number } | { kind: "exit" };

export const scrubKeyIntent = (key: string): ScrubKeyIntent | null => {
  switch (key) {
    case "ArrowLeft": return { kind: "step", delta: -1 };
    case "ArrowRight": return { kind: "step", delta: +1 };
    case "Escape": return { kind: "exit" };
    default: return null;
  }
};
