import { renderLoading } from "./loading.ts";

// ⌘P — THE QUICK FINDER. Board "Quick find — ⌘P, three directions", direction B: one ranked list
// over the page, four kinds in it, no tabs.
//
// THIS MODULE BINDS KEYDOWN, AND THAT IS A DECISION, NOT AN OVERSIGHT. `sidebar.ts` deliberately
// binds none, because a third listener in the page's two-party Escape handshake broke it silently
// once already. A finder cannot be reached without a key, so it joins that handshake explicitly
// instead of pretending to be furniture: ⌘P is matched through the shared registry (never a
// hand-written combo), and Escape is consumed in the CAPTURE phase with preventDefault(), which is
// the exact signal `main.ts`'s `onEscape` and `select.ts`'s float already bail on. One keypress
// closes the finder or changes level -- never both.
//
// THE CARET COMES BACK. A reader pressing ⌘P was in the middle of a sentence. Closing without
// restoring focus and selection makes the finder something you pay for even when you change your
// mind, so what was focused and what was selected are both remembered and put back.

import { findRows, recordsReached, type FindCandidate, type FindRow } from "./find-rank.ts";
import { matchShortcut } from "../../shortcuts.ts";

export interface QuickFind {
  open(): void;
  /** True when it was open and is now closed -- the caller's signal that the key was spent here. */
  close(): boolean;
  isOpen(): boolean;
  destroy(): void;
}

export interface QuickFindOptions {
  readonly host: HTMLElement;
  /** Read fresh on every keystroke: a record can land, or a turn arrive, while the sheet is open. */
  readonly candidates: () => readonly FindCandidate[];
  readonly go: (row: FindRow) => void;
  readonly loadArchives?: () => Promise<void>;
  readonly win: Window;
}

const KIND_LABEL = { record: "record", passage: "passage", conversation: "conversation", staff: "staff", place: "page", act: "action" } as const;

export const mountQuickFind = (opts: QuickFindOptions): QuickFind => {
  const { host, win } = opts;
  const doc = host.ownerDocument;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    node.className = className;
    return node;
  };

  const sheet = el("div", "zoom-find-sheet");
  const fieldRow = el("div", "zoom-find-field");
  const field = el("input", "zoom-find-input");
  field.type = "text";
  field.placeholder = "Search Colophon…";
  field.setAttribute("aria-label", "Find a record, a passage, a conversation or a member of staff");
  field.autocomplete = "off";
  const count = el("span", "zoom-find-count");
  fieldRow.append(field, count);

  const list = el("div", "zoom-find-list");
  list.setAttribute("role", "listbox");

  const foot = el("div", "zoom-find-foot");
  for (const hint of ["↑↓ move", "↵ go there", "esc back to the word you left"]) {
    const span = el("span", "zoom-find-hint");
    span.textContent = hint;
    foot.append(span);
  }

  const archiveLabel = el("label", "zoom-find-archives");
  const archiveToggle = el("input", "");
  archiveToggle.type = "checkbox";
  archiveLabel.append(archiveToggle, doc.createTextNode(" Include archived"));
  const archiveStatus = el("span", "zoom-find-hint");
  archiveLabel.append(archiveStatus);
  const scope = el("p", "zoom-find-scope");
  scope.textContent = "Records, passages, conversations and staff";
  sheet.append(fieldRow, scope, archiveLabel, list, foot);
  host.append(sheet);
  host.hidden = true;

  let rows: readonly FindRow[] = [];
  let at = 0;
  let returnTo: { element: HTMLElement | null; range: Range | null } = { element: null, range: null };

  /** The row's own words, with the matched letters marked and nothing else. */
  const words = (row: FindRow): HTMLElement => {
    const line = el("span", "zoom-find-words");
    if (row.at < 0) {
      line.textContent = row.text;
      return line;
    }
    const before = doc.createElement("span");
    before.textContent = row.text.slice(0, row.at);
    const hit = el("mark", "zoom-find-hit");
    hit.textContent = row.text.slice(row.at, row.at + row.length);
    const after = doc.createElement("span");
    after.textContent = row.text.slice(row.at + row.length);
    line.append(before, hit, after);
    return line;
  };

  const paint = (): void => {
    list.replaceChildren(...rows.map((row, index) => {
      const item = el("button", "zoom-find-row");
      item.type = "button";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(index === at));
      if (index === at) item.dataset["here"] = "";
      item.dataset["kind"] = row.kind;

      const body = el("span", "zoom-find-body");
      const where = el("span", "zoom-find-where");
      if (row.owed === true) {
        const dot = el("span", "zoom-find-owed");
        dot.setAttribute("aria-hidden", "true");
        where.append(dot);
      }
      const whereText = doc.createElement("span");
      whereText.textContent = row.where;
      where.append(whereText);
      body.append(words(row), where);

      const kind = el("span", "zoom-find-kind");
      kind.textContent = KIND_LABEL[row.kind];
      item.append(body, kind);
      // `mousedown` rather than `click`: a click would first blur the field, and the blur handler
      // closes the sheet, so the click would land on an element that is already gone.
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
        at = index;
        choose();
      });
      return item;
    }));
  };

  const refresh = (): void => {
    rows = findRows(field.value, opts.candidates().filter((row) => archiveToggle.checked || row.archived !== true), 12, archiveToggle.checked);
    at = 0;
    const reached = recordsReached(rows);
    count.textContent = rows.length === 0
      ? (field.value.trim() === "" ? "" : "nothing by that name")
      : `${rows.length} in ${reached} ${reached === 1 ? "record" : "records"}`;
    paint();
  };

  archiveToggle.addEventListener("change", async () => {
    refresh();
    if (!archiveToggle.checked || opts.loadArchives === undefined) return;
    archiveStatus.removeAttribute("role");
    renderLoading(archiveStatus, "Loading archived records");
    try {
      await opts.loadArchives();
      archiveStatus.textContent = "";
    } catch {
      archiveStatus.setAttribute("role", "status");
      archiveStatus.textContent = " · Could not load archives. Try again.";
    }
    if (!host.hidden) refresh();
  });

  const restore = (): void => {
    const { element, range } = returnTo;
    element?.focus();
    if (range !== null) {
      const selection = doc.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    returnTo = { element: null, range: null };
  };

  const close = (): boolean => {
    if (host.hidden) return false;
    host.hidden = true;
    field.value = "";
    rows = [];
    list.replaceChildren();
    restore();
    return true;
  };

  const choose = (): void => {
    const row = rows[at];
    if (row === undefined) return;
    close();
    opts.go(row);
  };

  const open = (): void => {
    if (!host.hidden) return;
    const active = doc.activeElement;
    const selection = doc.getSelection();
    returnTo = {
      element: active instanceof HTMLElement ? active : null,
      range: selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null,
    };
    host.hidden = false;
    archiveToggle.checked = false;
    field.value = "";
    refresh();
    field.focus();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.defaultPrevented && matchShortcut("quick-find", event)) {
      event.preventDefault();
      // The browser's own Print dialog is the thing being beaten here, and it is beaten by
      // preventDefault alone -- stopPropagation would also silence the page's other listeners.
      if (host.hidden) open(); else close();
      return;
    }
    if (host.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length === 0) return;
      at = (at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
      paint();
      // Optional-called: a list row is an HTMLElement in every browser and in none of jsdom's.
      (list.children[at] as HTMLElement | undefined)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && event.target !== archiveToggle) {
      event.preventDefault();
      choose();
    }
  };

  // CAPTURE, so Escape is consumed before the level router sees it (main.ts:429 bails on
  // defaultPrevented), and so ⌘P is caught wherever the caret is -- including inside the editor.
  win.document.addEventListener("keydown", onKeyDown, true);
  const onInput = (): void => refresh();
  field.addEventListener("input", onInput);
  // Clicking the page outside the sheet is a dismissal, and the caret still comes back.
  const onPointerDown = (event: PointerEvent): void => {
    if (host.hidden || sheet.contains(event.target as Node)) return;
    close();
  };
  win.document.addEventListener("pointerdown", onPointerDown, true);

  return {
    open,
    close,
    isOpen: () => !host.hidden,
    destroy: () => {
      win.document.removeEventListener("keydown", onKeyDown, true);
      win.document.removeEventListener("pointerdown", onPointerDown, true);
      field.removeEventListener("input", onInput);
      host.replaceChildren();
      host.hidden = true;
    },
  };
};
