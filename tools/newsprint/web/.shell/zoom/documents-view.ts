// The record list. One row per document, one --obligation dot when that record owes this seat,
// and the current record marked by weight rather than by a second hue.
//
// NO STATE SENTENCES. zoom-shell §9 retires them; `shelf-state.ts` is reused for its counts and
// its `stateSentence` is never called.

import { byActivity, type ShelfDocument } from "../../documents.ts";
import type { ShelfState } from "../../shelf-state.ts";
import type { ContentsEntry } from "../../table-of-contents.ts";
import { renderOutline } from "./outline-view.ts";

export interface DocumentRow {
  readonly name: string;
  readonly title: string;
  readonly owed: boolean;
  readonly current: boolean;
}

/**
 * `current` is PASSED IN, never derived from `location.pathname` here: this page is served at
 * `/<record>/zoom/`, and `currentDocumentName` would read that as the record `"<record>/zoom"` --
 * the same misreading that made Z1's boot fetch `/<record>/zoom/doc` and 404.
 *
 */
export const documentRows = (
  docs: readonly ShelfDocument[],
  states: readonly ShelfState[],
  current: string | null,
): readonly DocumentRow[] => {
  const owed = new Set(states.filter((state) => state.waiting).map((state) => state.record));
  return byActivity(docs).map((doc) => ({
    name: doc.name,
    title: doc.title ?? doc.name,
    owed: owed.has(doc.name),
    current: doc.name === current,
  }));
};

export const renderDocuments = (
  host: HTMLElement,
  rows: readonly DocumentRow[],
  onOpen: (name: string) => void,
  outline?: { readonly entries: readonly ContentsEntry[]; readonly onOpen: (key: string) => void },
): void => {
  const page = host.ownerDocument;
  const seen = new Set<string>();
  host.replaceChildren(...rows.map((row) => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-doc-row";
    const title = page.createElement("span");
    title.className = "zoom-doc-title";
    title.textContent = title.title = row.title;
    button.append(title);
    if (seen.has(row.title)) {
      const source = page.createElement("span");
      source.className = "zoom-doc-source";
      source.textContent = source.title = row.name;
      button.append(source);
    }
    seen.add(row.title);
    if (row.current) button.setAttribute("aria-current", "page");
    if (row.owed) {
      const dot = page.createElement("span");
      dot.className = "zoom-doc-dot";
      // The dot is not decoration: a reader who cannot see it is told the same thing.
      dot.setAttribute("aria-label", "waiting on you");
      button.append(dot);
    }
    button.addEventListener("click", () => onOpen(row.name));
    const entry = page.createElement("div");
    entry.className = "zoom-doc-entry";
    entry.append(button);
    if (row.current && outline !== undefined) {
      const nested = page.createElement("nav");
      nested.className = "zoom-doc-outline";
      nested.setAttribute("aria-label", `Outline for ${row.title}`);
      renderOutline(nested, outline.entries, null, outline.onOpen);
      entry.append(nested);
    }
    return entry;
  }));
};
