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
  const details = document.createElement("details");
  details.className = "contents-disclosure";

  const summary = document.createElement("summary");
  summary.className = "contents-summary";
  const label = document.createElement("span");
  label.textContent = "Contents";
  const count = document.createElement("span");
  count.className = "contents-count";
  summary.append(label, count);

  // Wide layouts replace the interactive disclosure label with a quiet sidebar heading.
  // Keeping both in the DOM lets CSS switch modes immediately when the viewport or Margin
  // changes, without rebuilding the outline or duplicating navigation controls.
  const sidebarHeading = document.createElement("div");
  sidebarHeading.className = "contents-sidebar-heading";
  sidebarHeading.setAttribute("aria-hidden", "true");
  const sidebarLabel = document.createElement("span");
  sidebarLabel.textContent = "Contents";
  const sidebarCount = document.createElement("span");
  sidebarCount.className = "contents-count";
  sidebarHeading.append(sidebarLabel, sidebarCount);

  const list = document.createElement("ol");
  list.className = "contents-list";
  details.append(summary, list);
  opts.host.replaceChildren(sidebarHeading, details);

  let pending = false;
  let signature = "";

  const paint = (): void => {
    const entries = contentsEntries(opts.editorHost);
    const nextSignature = JSON.stringify(entries);
    if (nextSignature === signature) return;
    signature = nextSignature;

    opts.host.hidden = entries.length === 0;
    const countText = `${entries.length} ${entries.length === 1 ? "heading" : "headings"}`;
    count.textContent = countText;
    sidebarCount.textContent = countText;

    const items = entries.map((entry) => {
      const item = document.createElement("li");
      item.className = "contents-item";
      item.dataset["level"] = String(entry.level);

      const button = document.createElement("button");
      button.type = "button";
      button.className = "contents-link";
      button.dataset["target"] = entry.key;
      button.textContent = entry.title;
      button.addEventListener("click", () => {
        const heading = headingFor(opts.editorHost, entry.key);
        if (heading === null) return;
        // In compact mode the list is an overlay. Close it before moving the page so it cannot
        // cover the destination, and return focus to the still-visible disclosure control. On
        // a wide desk the summary is absent and the persistent sidebar must remain untouched.
        if (getComputedStyle(summary).display !== "none") {
          details.open = false;
          summary.focus({ preventScroll: true });
        }
        if (opts.onNavigate !== undefined) opts.onNavigate(heading);
        else heading.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      item.append(button);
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
