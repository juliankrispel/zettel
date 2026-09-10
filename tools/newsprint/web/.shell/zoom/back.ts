// THE WAY BACK, IN THE GUTTER (board 2B8-0, "THE WAY BACK LIVES IN THE GUTTER").
//
// Escape has climbed a level since Z1, and the crumb's parent segments have been doors since
// FIX 4b -- but neither says so. A reader who has not been told cannot discover a keystroke, and
// a crumb segment that happens to be clickable looks exactly like one that is not. So the route
// that already works was invisible, which is not the same thing as absent, and is worse: the page
// silently asked every reader to guess.
//
// PREVIOUS RULING (reversed by the owner, 2026-09-10): IT NAMES ITS DESTINATION, NOT ITSELF. "← Insulin" at Level 2, "← peptide hormone" from a branch
// -- because the reader is choosing between staying here and going THERE, and "Back" answers the
// wrong half of that. The key prints beside it in `--font-address`, which is this page's own
// grammar for a thing you type.
// The destination now lives in a hover/focus tooltip: the owner found the printed name too
// wide. Keep the crumb-parent derivation and accessible name; only disclosure changed.
//
// ONE ACT, NOT TWO. Activating this is `router.up()` -- the same call Escape makes, through the
// same router, so there is no second idea of where "up" is that could drift from the first.
//
// THE GUTTER IS THE SPACE THE MARGIN LEFT (spec §3 retires the margin lane). Nothing else claims
// it, and putting the control there keeps the reading column exactly as wide as it was.

export interface BackControl {
  /**
   * Name the destination, or take the control away. `null` is Level 0, where `router.up()`
   * returns false and a door that goes nowhere would be worse than no door.
   */
  render(label: string | null): void;
  destroy(): void;
}

export interface BackOptions {
  readonly host: HTMLElement;
  /** The same act as `router.up()`. `main.ts` hands the router's own method in. */
  readonly up: () => void;
}

/**
 * What the way back is called: the crumb's PARENT segment, read off the crumb the bar was
 * already given rather than derived a second time from the level.
 *
 * The full crumb after `Library` is `[record, ...trail]` (`zoom/topbar.ts` builds it from exactly
 * those two things), so the parent of the level on screen is its last-but-one segment. At Level 2
 * the trail is `[passage]` and that is the RECORD -- board 2B8-0's "← Insulin". At Level 3 the
 * trail is `[passage, "archivist, 3h ago"]` and it is the passage -- "← peptide hormone". At
 * Level 0 there is nothing but the record, so there is no parent and no control.
 *
 * An empty title is `null` too: the record's name is blank for the moment between the page
 * painting and `onRecordMounted` landing, and "←  esc" with a hole in it is not a destination.
 */
export const backLabel = (title: string, trail: readonly string[]): string | null => {
  const segments = [title, ...trail];
  if (segments.length < 2) return null;
  const parent = segments[segments.length - 2] ?? "";
  return parent === "" ? null : parent;
};

export const mountBack = (opts: BackOptions): BackControl => {
  const doc = opts.host.ownerDocument;

  // A real <button>: it is a route, and a <span> with a click handler is reachable by no keyboard
  // at all. Same reasoning, same dress, as `.zoom-turn-replies` and `.zoom-passage-row`.
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "zoom-back";

  // Decorative: the accessible name is written on the button itself, so a screen reader that read
  // this too would hear the arrow announced as "left arrow" in the middle of it.
  const arrow = doc.createElement("span");
  arrow.className = "zoom-back-arrow";
  arrow.textContent = "←";
  arrow.setAttribute("aria-hidden", "true");

  const tooltip = doc.createElement("span");
  tooltip.id = "zoom-back-destination";
  tooltip.className = "zoom-back-tooltip";
  tooltip.setAttribute("role", "tooltip");
  button.setAttribute("aria-labelledby", tooltip.id);

  // `<kbd>`, not a styled span: this is a key you press, and the element that means that already
  // exists. Hidden from the accessible name for the same reason the arrow is -- the keystroke is
  // announced by nothing here, because a screen-reader user reaches this control by focusing it.
  const key = doc.createElement("kbd");
  key.className = "zoom-back-key";
  key.textContent = "esc";
  key.setAttribute("aria-hidden", "true");

  button.append(arrow, key, tooltip);
  opts.host.append(button);
  opts.host.hidden = true;

  const onClick = (): void => opts.up();
  button.addEventListener("click", onClick);

  return {
    render: (next) => {
      opts.host.hidden = next === null;
      if (next === null) return;
      tooltip.textContent = `Back to ${next}`;
      button.setAttribute("aria-label", `Back to ${next}`);
      button.setAttribute("aria-keyshortcuts", "Escape");
    },
    destroy: () => {
      button.removeEventListener("click", onClick);
      opts.host.replaceChildren();
    },
  };
};
