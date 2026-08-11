export interface PassageScrollRuntime {
  readonly events: EventTarget;
  readonly requestFrame: (callback: FrameRequestCallback) => number;
  readonly setTimer: (callback: () => void, delay: number) => number;
  readonly clearTimer: (timer: number) => void;
}

const browserRuntime = (): PassageScrollRuntime => ({
  events: document,
  requestFrame: (callback) => requestAnimationFrame(callback),
  setTimer: (callback, delay) => window.setTimeout(callback, delay),
  clearTimer: (timer) => window.clearTimeout(timer),
});

/**
 * Centre one passage and report the visual arrival, not merely the scroll request.
 *
 * `scrollend` is the authoritative smooth-scroll boundary. Three quiet frames cover the case
 * where the passage was already centred and the browser therefore emits no scroll event at all;
 * the timer is only a compatibility valve for engines without `scrollend`.
 */
export const scrollPassageIntoView = (
  target: HTMLElement,
  behavior: ScrollBehavior,
  onSettled: () => void,
  runtime: PassageScrollRuntime = browserRuntime(),
): void => {
  if (behavior === "auto") {
    target.scrollIntoView({ block: "center", behavior });
    onSettled();
    return;
  }

  let finished = false;
  let sawScroll = false;
  let quietFrames = 0;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    runtime.events.removeEventListener("scroll", onScroll);
    runtime.events.removeEventListener("scrollend", finish);
    runtime.clearTimer(fallback);
    onSettled();
  };
  const onScroll = (): void => { sawScroll = true; };
  runtime.events.addEventListener("scroll", onScroll, { passive: true });
  runtime.events.addEventListener("scrollend", finish, { once: true });
  const fallback = runtime.setTimer(finish, 1_400);

  target.scrollIntoView({ block: "center", behavior });

  const observeQuietStart = (): void => {
    if (finished || sawScroll) return;
    quietFrames += 1;
    if (quietFrames >= 3) {
      finish();
      return;
    }
    runtime.requestFrame(observeQuietStart);
  };
  runtime.requestFrame(observeQuietStart);
};
