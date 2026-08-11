export interface ContentsEntry {
  readonly key: string;
  readonly level: 1 | 2 | 3;
  readonly title: string;
}

export interface TableOfContents {
  /** Queue one derivation from the editor DOM. Repeated calls in a frame coalesce. */
  refresh(): void;
}

const HEADING_SELECTOR = "h1[data-z], h2[data-z], h3[data-z]";

const normalizedTitle = (heading: HTMLElement): string => {
  const title = heading.textContent?.replace(/\s+/g, " ").trim() ?? "";
  return title || "Untitled heading";
};

/** Derive the visible document outline, in document order, from the editor's canonical DOM. */
export const contentsEntries = (editorHost: HTMLElement): readonly ContentsEntry[] =>
  [...editorHost.querySelectorAll<HTMLElement>(HEADING_SELECTOR)].flatMap((heading) => {
    const key = heading.dataset["z"];
    if (key === undefined) return [];
    return [{
      key,
      level: Number(heading.tagName.slice(1)) as 1 | 2 | 3,
      title: normalizedTitle(heading),
    }];
  });

const headingFor = (editorHost: HTMLElement, key: string): HTMLElement | null =>
  [...editorHost.querySelectorAll<HTMLElement>(HEADING_SELECTOR)]
    .find((heading) => heading.dataset["z"] === key) ?? null;

/**
 * Mount the Newsprint contents apparatus.
 *
 * The editor's existing repaint seam calls `refresh()`, but derivation is deferred to the next
 * animation frame. That keeps the synchronous input path free of a document walk and coalesces
 * a burst of local/peer paints into one outline update.
 */
export const createTableOfContents = (opts: {
  readonly editorHost: HTMLElement;
  readonly host: HTMLElement;
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
  readonly onNavigate?: (heading: HTMLElement) => void;
}): TableOfContents => {
  const requestFrame = opts.requestFrame ?? requestAnimationFrame;
  const list = document.createElement("ol");
  list.className = "contents-list";
  opts.host.replaceChildren(list);

  let pending = false;
  let signature = "";

  const paint = (): void => {
    const entries = contentsEntries(opts.editorHost);
    const nextSignature = JSON.stringify(entries);
    if (nextSignature === signature) return;
    signature = nextSignature;

    opts.host.hidden = entries.length === 0;

    const items = entries.map((entry) => {
      const item = document.createElement("li");
      item.className = "contents-item";
      item.dataset["level"] = String(entry.level);

      const heading = headingFor(opts.editorHost, entry.key);
      const link = document.createElement("a");
      link.className = "contents-link";
      link.dataset["target"] = entry.key;
      link.setAttribute("href", `#${heading?.id ?? ""}`);
      const title = document.createElement("span");
      title.className = "contents-link-label";
      title.textContent = entry.title;
      link.append(title);
      link.addEventListener("click", (event) => {
        const heading = headingFor(opts.editorHost, entry.key);
        if (heading === null) return;
        if (opts.onNavigate !== undefined) {
          // Keep the native href as a no-script fallback, but do not let its immediate fragment
          // jump race Newsprint's centred smooth arrival when the controller is present.
          event.preventDefault();
          opts.onNavigate(heading);
        }
      });
      item.append(link);
      return item;
    });
    list.replaceChildren(...items);
  };

  return {
    refresh: () => {
      if (pending) return;
      pending = true;
      requestFrame(() => {
        pending = false;
        paint();
      });
    },
  };
};
