import { renderContentsView } from "./table-of-contents-view.tsx";

export interface ContentsEntry {
  readonly key: string;
  readonly level: 1 | 2 | 3;
  readonly title: string;
  /**
   * `§01`, `§02` … over the TOP-LEVEL headings only, so a section has a name a thread can be
   * addressed by. Sub-headings carry none: a number that reset under every parent would name two
   * different places the same thing.
   */
  readonly ordinal?: number;
  /** Open threads anchored inside this section, INCLUDING its sub-sections. */
  readonly threads: number;
  /** At least one of them is waiting on the reader -- the outline's half of the anchor's colour. */
  readonly waiting: boolean;
}

export interface TableOfContents {
  /** Queue one derivation from the editor DOM. Repeated calls in a frame coalesce. */
  refresh(): void;
}

import { handleFromClassList } from "./thread-class.ts";

const HEADING_SELECTOR = "h1[data-z], h2[data-z], h3[data-z]";

const normalizedTitle = (heading: HTMLElement): string => {
  const title = heading.textContent?.replace(/\s+/g, " ").trim() ?? "";
  return title || "Untitled heading";
};

/**
 * Derive the visible document outline, in document order, from the editor's canonical DOM.
 *
 * WHY THE ANCHORS ARE WALKED WITH THE HEADINGS. The outline used to be structure alone -- headings
 * and nothing else -- so on a record with four open conversations it told you where the SECTIONS
 * were and not where the WORK was. Both live in this same DOM, in the same order, so one pass over
 * the two selectors attributes every anchor to the heading above it. No offsets, no measuring, no
 * second source of truth about where a thread sits.
 *
 * DEDUPED BY HANDLE, because a decoration spanning a block boundary paints one thread as several
 * elements (`decorationsFor` says so in as many words). Counting elements would report a thread
 * that straddles a paragraph twice.
 *
 * ROLLED UP, because a section containing a sub-section contains its conversations too: a reader
 * scanning top-level rows for where the work is must not be told "none" by a parent whose child
 * holds three.
 */
export const contentsEntries = (editorHost: HTMLElement): readonly ContentsEntry[] => {
  const rows: { key: string; level: 1 | 2 | 3; title: string; ordinal?: number;
                own: Set<string>; waiting: boolean }[] = [];
  let ordinal = 0;

  for (const el of editorHost.querySelectorAll<HTMLElement>(`${HEADING_SELECTOR}, [data-thread-count]`)) {
    if (el.dataset["z"] !== undefined && el.matches(HEADING_SELECTOR)) {
      const level = Number(el.tagName.slice(1)) as 1 | 2 | 3;
      if (level === 1) ordinal += 1;
      rows.push({
        key: el.dataset["z"], level, title: normalizedTitle(el),
        ...(level === 1 ? { ordinal } : {}),
        own: new Set(), waiting: false,
      });
      continue;
    }
    const row = rows.at(-1);
    if (row === undefined) continue; // an anchor above the first heading belongs to no section
    const handle = handleFromClassList(el.classList);
    if (handle === null || row.own.has(handle)) continue;
    row.own.add(handle);
    if (el.dataset["threadTurn"] === "yours") row.waiting = true;
  }

  // Roll each row's own anchors up into every shallower heading still open above it.
  return rows.map((row, i) => {
    let threads = row.own.size;
    let waiting = row.waiting;
    for (let j = i + 1; j < rows.length; j += 1) {
      const below = rows[j]!;
      if (below.level <= row.level) break;
      threads += below.own.size;
      waiting = waiting || below.waiting;
    }
    return {
      key: row.key, level: row.level, title: row.title,
      ...(row.ordinal === undefined ? {} : { ordinal: row.ordinal }),
      threads, waiting,
    };
  });
};

/**
 * Where in the document a thread sits: the section its anchor falls inside.
 *
 * A LOCATION, NOT AN IDENTITY. `§02 · Approach` is how a person says where something is; the
 * handle is what the record calls it. Section numbers move when a section is inserted above, so
 * this is never stored, never linked, and re-derived on every paint from the same walk the outline
 * uses. Naming it `sectionOf` rather than `addressOf` is the same caution: the record has
 * addresses, and they are not these.
 *
 * `null` for a thread anchored above the first heading, or in a record with no headings at all --
 * which is most short records, and is not a defect to paper over with "Untitled".
 */
export const sectionOf = (
  editorHost: HTMLElement,
  handle: string,
): { readonly ordinal?: number; readonly title: string } | null => {
  let current: { ordinal?: number; title: string } | null = null;
  let ordinal = 0;
  for (const el of editorHost.querySelectorAll<HTMLElement>(`${HEADING_SELECTOR}, [data-thread-count]`)) {
    if (el.dataset["z"] !== undefined && el.matches(HEADING_SELECTOR)) {
      const level = Number(el.tagName.slice(1));
      if (level === 1) ordinal += 1;
      current = { ...(level === 1 ? { ordinal } : {}), title: normalizedTitle(el) };
      continue;
    }
    if (handleFromClassList(el.classList) === handle) return current;
  }
  return null;
};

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
  const renderView = (entries: readonly ContentsEntry[]): void => renderContentsView(opts.host, {
    entries,
    hrefFor: (key) => `#${headingFor(opts.editorHost, key)?.id ?? ""}`,
    onNavigate: (event, key) => {
      const heading = headingFor(opts.editorHost, key);
      if (heading === null || opts.onNavigate === undefined) return;
      // Keep the native href as a no-script fallback, but do not let its immediate fragment
      // jump race Newsprint's centred smooth arrival when the controller is present.
      event.preventDefault();
      opts.onNavigate(heading);
    },
  });
  renderView([]);

  let pending = false;
  let signature = "";

  const paint = (): void => {
    const entries = contentsEntries(opts.editorHost);
    const nextSignature = JSON.stringify(entries);
    if (nextSignature === signature) return;
    signature = nextSignature;

    opts.host.hidden = entries.length === 0;

    renderView(entries);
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
