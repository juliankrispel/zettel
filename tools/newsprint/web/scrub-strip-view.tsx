import type { Tick } from "@zettel/marginalia";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { slipTextFor, type StripHandlers } from "./scrub-strip-model.ts";

export interface ScrubStripViewProps {
  readonly ticks: readonly Tick[];
  readonly position: number;
  readonly handlers: StripHandlers;
  readonly followFocusedTick: boolean;
}

/** Preact owns keyed ticks, the hover/focus slip, and the strip controls. */
export const ScrubStripView = ({
  ticks,
  position,
  handlers,
  followFocusedTick,
}: ScrubStripViewProps) => {
  const [slipIndex, setSlipIndex] = useState<number | null>(null);
  const currentRef = useRef<HTMLButtonElement>(null);
  const currentIndex = ticks.find((tick) => tick.index + 1 === position)?.index
    ?? ticks[0]?.index
    ?? null;

  useLayoutEffect(() => {
    if (followFocusedTick) currentRef.current?.focus({ preventScroll: true });
  }, [followFocusedTick, position]);

  const slip = slipIndex === null ? null : handlers.slipFor(slipIndex);
  return <div className="scrub-strip">
    <div className="scrub-strip__ticks">
      {ticks.map((tick) => <button
        type="button"
        className="scrub-strip__tick"
        data-tick={String(tick.index)}
        data-current={tick.index === currentIndex ? "" : undefined}
        style={{ "--tick-color": tick.color }}
        ref={tick.index === currentIndex ? currentRef : undefined}
        key={tick.index}
        onClick={() => handlers.onScrubTo(tick.index + 1)}
        onMouseEnter={() => setSlipIndex(tick.index)}
        onFocus={() => setSlipIndex(tick.index)}
      />)}
    </div>
    <div className="scrub-strip__slip" data-scrub-slip="" hidden={slip === null}>
      {slip === null ? "" : slipTextFor(slip.kind, slip.agent, slip.claimedTime)}
    </div>
    <p className="scrub-strip__notice">
      Viewing the past — presence paused, threads shown at now.
    </p>
    <button
      type="button"
      data-scrub-exit=""
      className="scrub-strip__exit"
      onClick={handlers.onExit}
    >Return to now</button>
  </div>;
};
