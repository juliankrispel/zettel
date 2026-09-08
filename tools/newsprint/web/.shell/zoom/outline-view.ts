// The current record's headings. Structure, and nothing else.
//
// `ContentsEntry` carries `threads` and `waiting`, and this view ignores both -- deliberately.
// A dot per section is the minimap's owed tick returning under the Outline's name: debt located
// by position, when debt already has two homes on this page (the marks in the text, and the
// state dot that takes you to the first). The derivation is reused unchanged rather than forked
// to delete two fields nobody reads.

import type { ContentsEntry } from "../../table-of-contents.ts";

export const renderOutline = (
  host: HTMLElement,
  entries: readonly ContentsEntry[],
  current: string | null,
  onOpen: (key: string) => void,
): void => {
  const page = host.ownerDocument;
  host.replaceChildren(...entries.map((entry) => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-outline-row";
    button.dataset["level"] = String(entry.level);
    button.textContent = entry.ordinal === undefined
      ? entry.title
      : `§${String(entry.ordinal).padStart(2, "0")} ${entry.title}`;
    if (entry.key === current) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => onOpen(entry.key));
    return button;
  }));
};
