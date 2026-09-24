// tools/newsprint/web/popover-hover.ts
//
// THE PAUSE BEFORE A FLOAT OPENS, AND THE GRACE BEFORE IT CLOSES -- once, for every popover.
//
// Every hover-opened float in this app wants the same two timers: wait before speaking, so a
// pointer crossing a list does not fire one float per row; and wait before going, so the pointer
// can travel from the subject to the float without the float vanishing on the way. Three sites had
// already written those timers by hand around the shared constants (`select.ts`'s link preview,
// `door.ts`, `suggestion-marks.ts`), and the fourth -- the shelf row's float -- was written with
// the first and WITHOUT the second, which is exactly the defect the owner met on screen: a popover
// you cannot reach with the mouse (2026-09-22).
//
// A CONSTANT IS NOT A BEHAVIOUR. Sharing `POPOVER_HOVER_DELAY_MS` and `POPOVER_LEAVE_GRACE_MS` made
// the NUMBERS agree while each site still decided for itself whether to use both, in which order,
// and what cancels what. This is the behaviour they were all approximating, so the next float gets
// it by construction rather than by remembering.
import { POPOVER_HOVER_DELAY_MS, POPOVER_LEAVE_GRACE_MS } from "./floating-toolbar.tsx";

export interface HoverHandoff {
  /**
   * A pointer arrived on something that can speak. Opens after the shared pause.
   *
   * `now` skips it: keyboard focus is deliberate, and a reader who has tabbed to a row is not
   * passing through it.
   */
  point(open: () => void, opts?: { readonly now?: boolean }): void;
  /** The pointer left. Closes after the shared grace -- unless something points again first. */
  release(close: () => void): void;
  /** The pointer arrived somewhere that should keep the float open: the float itself. */
  hold(): void;
  /** Close now, cancelling both timers: Escape, a scroll, a click that has done its work. */
  settle(close: () => void): void;
  destroy(): void;
}

export interface HoverHandoffOptions {
  readonly win?: Window;
  /** Overridable for tests that want to prove the pause rather than wait for it. */
  readonly pauseMs?: number;
  readonly graceMs?: number;
}

export const createHoverHandoff = (opts: HoverHandoffOptions = {}): HoverHandoff => {
  const win = opts.win ?? window;
  const pause = opts.pauseMs ?? POPOVER_HOVER_DELAY_MS;
  const grace = opts.graceMs ?? POPOVER_LEAVE_GRACE_MS;
  let opening = 0;
  let closing = 0;

  const clear = (): void => {
    win.clearTimeout(opening);
    win.clearTimeout(closing);
    opening = closing = 0;
  };

  return {
    point: (open, pointOpts) => {
      clear();
      if (pointOpts?.now === true) return open();
      opening = win.setTimeout(open, pause);
    },
    release: (close) => {
      win.clearTimeout(opening);
      win.clearTimeout(closing);
      closing = win.setTimeout(close, grace);
    },
    hold: () => { clear(); },
    settle: (close) => { clear(); close(); },
    destroy: clear,
  };
};
