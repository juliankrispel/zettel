export interface FigureCaptionDoors {
  /** Queue one scan after the editor has reconciled its figure islands. */
  refresh(): void;
}

const directCaption = (figure: HTMLElement): HTMLElement | null =>
  [...figure.children].find((child): child is HTMLElement => child.tagName === "FIGCAPTION") ?? null;

const keepCaptionOpen = (figure: HTMLElement, caption: HTMLElement, door: HTMLButtonElement): void => {
  queueMicrotask(() => {
    const active = document.activeElement;
    if (active !== caption && active !== door && !caption.contains(active)) {
      figure.classList.remove("is-caption-intent");
    }
  });
};

const addDoor = (figure: HTMLElement, caption: HTMLElement): void => {
  if ([...figure.children].some((child) => child.classList.contains("figure-caption-door"))) return;

  // Contenteditable captions are focusable in browsers, but an explicit programmatic target
  // also makes the door reliable in DOM implementations that do not infer that behaviour.
  if (!caption.hasAttribute("tabindex")) caption.tabIndex = -1;

  const door = document.createElement("button");
  door.type = "button";
  door.className = "figure-caption-door";
  door.contentEditable = "false";
  door.setAttribute("aria-label", "Add figure caption");
  door.textContent = "+ Caption";

  door.addEventListener("blur", () => keepCaptionOpen(figure, caption, door));
  door.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    figure.classList.add("is-caption-intent");
    caption.focus();
  });
  caption.addEventListener("blur", () => keepCaptionOpen(figure, caption, door));

  figure.append(door);
};

/**
 * Add presentation-only caption doors to figure islands.
 *
 * The old CSS revealed an empty figcaption on figure hover, changing the figure's height and
 * moving every following block. This controller leaves the caption collapsed until explicit
 * intent and puts an absolutely positioned control over the existing figure box instead.
 */
export const createFigureCaptionDoors = (opts: {
  readonly host: HTMLElement;
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
}): FigureCaptionDoors => {
  const requestFrame = opts.requestFrame ?? requestAnimationFrame;
  let pending = false;

  return {
    refresh: () => {
      if (pending) return;
      pending = true;
      requestFrame(() => {
        pending = false;
        for (const figure of opts.host.querySelectorAll<HTMLElement>("figure")) {
          const caption = directCaption(figure);
          if (caption !== null) addDoor(figure, caption);
        }
      });
    },
  };
};
