export const LAYOUT_CHANGE_EVENT = "newsprint:layoutchange";

/**
 * Coalesce CSS-only geometry changes behind one presentation refresh per frame.
 * The refresh is the conversation assembly's existing paint callback; this scheduler owns no
 * document, subscription, or render path of its own.
 */
export const createLayoutRefreshScheduler = (
  refresh: () => void,
  requestFrame: (callback: FrameRequestCallback) => number = requestAnimationFrame,
): (() => void) => {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    requestFrame(() => {
      pending = false;
      refresh();
    });
  };
};
