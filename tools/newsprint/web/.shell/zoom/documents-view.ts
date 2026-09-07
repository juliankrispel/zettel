// The record list. One row per document, one --obligation dot when that record owes this seat,
// and the current record marked by weight rather than by a second hue.
//
// NO STATE SENTENCES. zoom-shell §9 retires them; `shelf-state.ts` is reused for its counts and
// its `stateSentence` is never called.

import type { ShelfDocument } from "../../documents.ts";
import type { ShelfState } from "../../shelf-state.ts";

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
 */
export const documentRows = (
  docs: readonly ShelfDocument[],
  states: readonly ShelfState[],
  current: string | null,
): readonly DocumentRow[] => {
  const owed = new Set(states.filter((state) => state.waiting).map((state) => state.record));
  return docs.map((doc) => ({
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
): void => {
  const page = host.ownerDocument;
  host.replaceChildren(...rows.map((row) => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-doc-row";
    button.textContent = row.title;
    if (row.current) button.setAttribute("aria-current", "page");
    if (row.owed) {
      const dot = page.createElement("span");
      dot.className = "zoom-doc-dot";
      // The dot is not decoration: a reader who cannot see it is told the same thing.
      dot.setAttribute("aria-label", "waiting on you");
      button.append(dot);
    }
    button.addEventListener("click", () => onOpen(row.name));
    return button;
  }));
};
