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

/** What the pane needs to draw the records somebody has put away, and the acts that move them. */
export interface ArchiveView {
  /** Their shelf names, in the order the arrangement gave them. */
  readonly rows: readonly { readonly name: string; readonly title: string }[];
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Put one away, or take it back. The pane never learns the claim's shape; the host appends it. */
  readonly onArchive: (name: string, archived: boolean) => void;
}

export const renderDocuments = (
  host: HTMLElement,
  rows: readonly DocumentRow[],
  onOpen: (name: string) => void,
  outline?: { readonly entries: readonly ContentsEntry[]; readonly onOpen: (key: string) => void },
  archive?: ArchiveView,
  onNew?: (name: string) => Promise<string | null>,
): void => {
  const page = host.ownerDocument;
  const seen = new Set<string>();
  // THE ONE ACT YOU DO OFTEN SITS WHERE THE EYE STARTS. Archiving is rare and lives at the end of
  // the scroll; making a record is the opposite, and the top of a pane is for what you reach for
  // most. Quiet at rest so a list of titles still reads as a list of titles.
  // A shelf refresh may arrive while somebody is naming a record. Keep that field and its
  // selection alive; replacing a draft with a fresh button would silently discard their answer.
  const draft = host.querySelector<HTMLFormElement>(".zoom-doc-create");
  const focused = draft?.contains(page.activeElement) ? page.activeElement as HTMLElement : null;
  const opener = onNew === undefined ? [] : [draft ?? (() => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-doc-new";
    button.textContent = "+ New record";
    button.addEventListener("click", () => {
      const form = page.createElement("form");
      form.className = "zoom-doc-create";
      const input = page.createElement("input");
      input.className = "zoom-doc-name";
      input.type = "text";
      input.placeholder = "Record name";
      input.setAttribute("aria-label", "Record directory name");
      input.setAttribute("aria-describedby", "zoom-doc-name-error");
      const error = page.createElement("span");
      error.id = "zoom-doc-name-error";
      error.className = "zoom-doc-name-error";
      error.setAttribute("role", "alert");
      let submitting = false;
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitting) return;
        submitting = true;
        input.readOnly = true;
        const reason = await onNew(input.value.trim());
        submitting = false;
        input.readOnly = false;
        if (reason === null) { form.replaceWith(button); return; }
        error.textContent = reason;
        input.setAttribute("aria-invalid", "true");
        input.focus();
      });
      input.addEventListener("input", () => {
        error.textContent = "";
        input.removeAttribute("aria-invalid");
      });
      input.addEventListener("keydown", (event) => {
        // Enter belongs to the input method while it is choosing a character, not to birth.
        if (event.isComposing) { if (event.key === "Enter") event.preventDefault(); return; }
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (submitting) return;
        form.replaceWith(button);
        button.focus();
      });
      form.append(input, error);
      button.replaceWith(form);
      input.focus();
    });
    return button;
  })()];
  host.replaceChildren(...opener, ...rows.map((row) => {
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
    // THE ROW AND ITS ACT ARE ONE LINE; THE ENTRY IS A COLUMN. The current record's entry also
    // carries its outline BELOW the row, so making the entry itself a flex row laid the outline
    // out beside the title -- a record's headings marching sideways down the pane, pushing every
    // other record off the bottom. Measured in the running app, 2026-09-12.
    const head = page.createElement("div");
    head.className = "zoom-doc-head";
    head.append(button);
    entry.append(head);
    // THE ACT SITS BESIDE THE ROW, NEVER INSIDE IT. The row is a button; a second button within
    // it would be interactive inside interactive, which no screen reader and no keyboard reads
    // the way it looks. One word, muted at rest, and no confirm: archiving is reversible, this
    // project has no delete, and a dialog on a reversible act teaches a reader to dismiss dialogs.
    if (archive !== undefined) {
      const act = page.createElement("button");
      act.type = "button";
      act.className = "zoom-doc-act";
      act.textContent = "archive";
      act.setAttribute("aria-label", `Archive ${row.title}`);
      act.addEventListener("click", () => archive.onArchive(row.name, true));
      head.append(act);
    }
    if (row.current && outline !== undefined) {
      const nested = page.createElement("nav");
      nested.className = "zoom-doc-outline";
      nested.setAttribute("aria-label", `Outline for ${row.title}`);
      renderOutline(nested, outline.entries, null, outline.onOpen);
      entry.append(nested);
    }
    return entry;
  }));
  focused?.focus();
  if (archive === undefined) return;

  // THE LAST ROW OF THE SCROLL, and a terminus rather than a folder: it has no name of its own
  // and holds nothing but records. Closed by default, opening in place — no swapped view, nothing
  // to come back from, and an archived record opens in the centre like any other record, because
  // that is what it is.
  const disclosure = page.createElement("button");
  disclosure.type = "button";
  disclosure.className = "zoom-doc-archived";
  disclosure.setAttribute("aria-expanded", String(archive.open));
  const caret = page.createElement("span");
  caret.className = "zoom-doc-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = archive.open ? "\u2304" : "\u203a";
  const label = page.createElement("span");
  label.className = "zoom-doc-archived-label";
  label.textContent = "Archived";
  const count = page.createElement("span");
  count.className = "zoom-doc-archived-count";
  count.textContent = String(archive.rows.length);
  disclosure.append(caret, label, count);
  disclosure.addEventListener("click", archive.onToggle);
  if (archive.rows.length === 0) return;
  host.append(disclosure);
  if (!archive.open) return;
  for (const row of archive.rows) {
    const entry = page.createElement("div");
    entry.className = "zoom-doc-entry zoom-doc-entry-archived";
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-doc-row zoom-doc-row-archived";
    const title = page.createElement("span");
    title.className = "zoom-doc-title";
    title.textContent = title.title = row.title;
    button.append(title);
    button.addEventListener("click", () => onOpen(row.name));
    const act = page.createElement("button");
    act.type = "button";
    act.className = "zoom-doc-act";
    act.textContent = "restore";
    act.setAttribute("aria-label", `Restore ${row.title}`);
    act.addEventListener("click", () => archive.onArchive(row.name, false));
    entry.append(button, act);
    host.append(entry);
  }
};
