export const REMOVED_PASSAGE_SENTENCE = "This passage was removed.";

/** Reader-local presentation for a named block whose marker is now a tombstone. */
export const createRemovedPassagePresenter = (opts: {
  readonly host: HTMLElement;
  readonly locate: (position: number) => HTMLElement | null;
}): {
  show(position: number): void;
  clear(): void;
  destroy(): void;
} => {
  let notice: HTMLElement | null = null;
  const clear = (): void => {
    notice?.remove();
    notice = null;
    opts.host.hidden = true;
  };
  return {
    show(position) {
      clear();
      opts.locate(position)?.scrollIntoView({ behavior: "smooth", block: "center" });
      notice = document.createElement("p");
      notice.setAttribute("role", "status");
      notice.textContent = REMOVED_PASSAGE_SENTENCE;
      opts.host.append(notice);
      opts.host.hidden = false;
    },
    clear,
    destroy: clear,
  };
};
