/**
 * Consume one Escape at this layer, close it, then return focus to its opener.
 * Content and presentation state remain the caller's responsibility.
 *
 * @param {HTMLElement} surface
 * @param {() => void} close
 * @param {() => void} focusOpener
 */
export const bindDismissible = (surface, close, focusOpener) => {
  const dismiss = () => {
    close();
    focusOpener();
  };
  const onKeyDown = (event) => {
    if (event.defaultPrevented || event.key !== "Escape"
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  };
  surface.addEventListener("keydown", onKeyDown);
  return {
    dismiss,
    destroy: () => surface.removeEventListener("keydown", onKeyDown),
  };
};
