// The record list. One row per document, one --obligation dot when that record owes this seat,
// and the current record marked by weight rather than by a second hue.
//
// NO STATE SENTENCES. zoom-shell §9 retires them; `shelf-state.ts` is reused for its counts and
// its `stateSentence` is never called.

import { byActivity, type ShelfDocument } from "../../documents.ts";
import type { ShelfState } from "../../shelf-state.ts";
import type { ContentsEntry } from "../../table-of-contents.ts";
import { renderOutline } from "./outline-view.ts";
import { changerOf, markFor, type Mark, type SeenState } from "./record-marks.ts";
import { rollUp, type Section } from "./sections.ts";
import { formatObservedTime } from "../../attribution.ts";
import { initialOf } from "../../mention-menu.ts";
import { discKindFor } from "./topbar.ts";

export interface DocumentRow {
  readonly copies?: readonly string[];
  readonly name: string;
  readonly title: string;
  readonly owed: boolean;
  readonly current: boolean;
  /** Absent unless a projection was supplied, and never present for `quiet` or `unknown`. */
  readonly mark?: "new" | "changed";
  /** Who changed it and how many others are in that unread run -- a changed row only. */
  readonly changer?: { readonly seat: string; readonly others: number };
  /** The server's observation of when this record last moved, short form ("8m"). */
  readonly when?: string;
  /** What the row says in words, for the disc's sake and for a reader who cannot see it. */
  readonly said?: string;
}

/** What `documentRows` needs to project marks: the ledger's answer, and who is asking. */
export interface MarkProjection {
  readonly seen: SeenState | null;
  readonly reader: string;
  readonly now?: number;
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
  marks?: MarkProjection,
): readonly DocumentRow[] => {
  const owed = new Set(states.filter((state) => state.waiting).map((state) => state.record));
  const byRecord = new Map(states.map((state) => [state.record, state]));
  return byActivity(docs).map((doc) => ({
    name: doc.name,
    ...(doc.copies === undefined ? {} : { copies: doc.copies }),
    title: doc.title ?? doc.name,
    owed: owed.has(doc.name),
    current: doc.name === current,
    // NO PROJECTION, NO MARKS -- and that is not the same as "nothing has changed". A caller
    // without a ledger answer (the shelf's first paint, a test of the old surface) draws exactly
    // what it drew before this feature existed.
    ...(marks === undefined ? {} : markFields(byRecord.get(doc.name), doc, marks)),
  }));
};

/** The mark half of a row: what the projection says, dressed for one line. */
const markFields = (
  state: ShelfState | undefined,
  doc: ShelfDocument,
  marks: MarkProjection,
): Partial<DocumentRow> => {
  if (state === undefined) return {};
  const mark = markFor(state, marks.seen, marks.reader);
  if (mark === "quiet" || mark === "unknown") return {};
  const age = formatObservedTime(doc.active, marks.now);
  const changer = marks.seen === null ? null : changerOf(state, marks.seen, marks.reader);
  const what = mark === "new" ? "created" : "changed";
  const who = changer === null
    ? (mark === "new" ? state.activity?.createdBy ?? null : null)
    : changer.others === 0
      ? changer.seat
      : `${changer.seat} and ${changer.others} other${changer.others === 1 ? "" : "s"}`;
  const said = [
    who === null ? `This record was ${what}` : `${who} ${what} this`,
    age?.long,
  ].filter((part) => part !== undefined && part !== null).join(" · ");
  return {
    mark,
    // A DISC SAYS WHO, SO IT REPLACES THE INK MARK RATHER THAN JOINING IT. Only a changed row can
    // name a single writer; a new record is a ring, because "new" is about the reader, not a seat.
    ...(mark === "changed" && changer !== null ? { changer } : {}),
    ...(age === null ? {} : { when: age.short }),
    said,
  };
};

/** What the pane needs to draw the records somebody has put away, and the acts that move them. */
export interface ArchiveView {
  /** Their shelf names, in the order the arrangement gave them. */
  readonly rows: readonly { readonly name: string; readonly title: string }[];
  readonly open: boolean;
  readonly onToggle: () => void;
}

/**
 * The two acts a marked row offers, revealed with its sentence on hover and keyboard focus.
 *
 * NOT A MENU, AND NOT A THIRD COLUMN. The shelf's own rule is that a row states rather than
 * announces, so these live where the sentence lives: out of sight at rest, present the moment the
 * row is reached by pointer or by Tab.
 */
export interface RowActs {
  /** Open the record and walk the passages somebody else changed (slice 2). */
  readonly onShowChanges: (name: string) => void;
  /** Mark this record's current edits read WITHOUT opening it. Never touches replies or owed. */
  readonly onDismiss: (name: string) => void;
}

/** How the shelf is arranged, when `shelf.zettel` says so. Absent means one flat list. */
export interface SectionView {
  readonly sections: readonly Section[];
  readonly ungrouped: readonly string[];
  readonly collapsed: ReadonlySet<string>;
  readonly onCollapse: (name: string, collapsed: boolean) => void;
}

export const renderDocuments = (
  host: HTMLElement,
  rows: readonly DocumentRow[],
  onOpen: (name: string) => void,
  outline?: { readonly entries: readonly ContentsEntry[]; readonly onOpen: (key: string) => void },
  archive?: ArchiveView,
  onNew?: (name: string) => Promise<string | null>,
  sections?: SectionView,
  acts?: RowActs,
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
      const actions = page.createElement("div");
      actions.className = "zoom-doc-create-actions";
      const create = page.createElement("button");
      create.type = "submit";
      create.className = "zoom-action";
      create.textContent = "Create";
      const cancel = page.createElement("button");
      cancel.type = "button";
      cancel.className = "zoom-action zoom-action-quiet";
      cancel.textContent = "Cancel";
      actions.append(cancel, create);
      let submitting = false;
      const dismiss = (): void => {
        if (submitting) return;
        form.replaceWith(button);
        button.focus();
      };
      cancel.addEventListener("click", dismiss);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitting) return;
        submitting = true;
        input.readOnly = true;
        create.disabled = cancel.disabled = true;
        form.setAttribute("aria-busy", "true");
        const reason = await onNew(input.value.trim());
        submitting = false;
        input.readOnly = false;
        create.disabled = cancel.disabled = false;
        form.removeAttribute("aria-busy");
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
        dismiss();
      });
      form.append(input, error, actions);
      button.replaceWith(form);
      input.focus();
    });
    return button;
  })()];
  const entryFor = (row: DocumentRow): HTMLElement => {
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
    // WHAT MOVED, IN TWO FIXED COLUMNS. The activity column carries the ring (new) or the
    // changer's disc (changed); the waiting column below carries the obligation dot. Both keep
    // their width whether or not they hold anything, so the marks line up down the pane instead
    // of sliding left when a neighbour has nothing to say.
    if (row.mark !== undefined) {
      const activity = page.createElement("span");
      activity.className = "zoom-doc-activity";
      if (row.changer !== undefined) {
        const disc = page.createElement("span");
        disc.className = `zoom-doc-changer zoom-disc zoom-disc-${discKindFor(row.changer.seat, "")}`;
        disc.textContent = initialOf(row.changer.seat);
        // The disc is who, not what: the row's own sentence below says both, so this is decoration
        // to a screen reader rather than a second, partial claim.
        disc.setAttribute("aria-hidden", "true");
        activity.append(disc);
      } else {
        const mark = page.createElement("span");
        mark.className = `zoom-doc-mark zoom-doc-mark-${row.mark}`;
        // A mark is a claim about somebody's work; it is never colour or shape alone.
        mark.setAttribute("aria-label", row.mark === "new" ? "New" : "Changed");
        activity.append(mark);
      }
      if (row.when !== undefined) {
        const when = page.createElement("span");
        when.className = "zoom-doc-when";
        when.textContent = row.when;
        when.setAttribute("aria-hidden", "true");
        activity.append(when);
      }
      button.append(activity);
    }
    // THE ACTS SIT WITH THE SENTENCE, and only on a row that has something to act on: a quiet
    // record offers nothing, because there is nothing to show or dismiss.
    if (acts !== undefined && row.mark !== undefined) {
      const bar = page.createElement("span");
      bar.className = "zoom-doc-acts";
      if (row.mark === "changed") {
        const show = page.createElement("button");
        show.type = "button";
        show.className = "zoom-doc-show-changes";
        show.textContent = "Show changes →";
        show.setAttribute("aria-label", `Show changes in ${row.title}`);
        show.addEventListener("click", (event) => { event.stopPropagation(); acts.onShowChanges(row.name); });
        bar.append(show);
      }
      const dismiss = page.createElement("button");
      dismiss.type = "button";
      dismiss.className = "zoom-doc-dismiss";
      dismiss.textContent = "Dismiss";
      // "Dismiss" alone is the same word on every row; a screen reader hears them in a list and
      // cannot tell which record it would clear.
      dismiss.setAttribute("aria-label", row.mark === "new"
        ? `Dismiss ${row.title}, a record new to this device`
        : `Dismiss changes in ${row.title}`);
      dismiss.addEventListener("click", (event) => { event.stopPropagation(); acts.onDismiss(row.name); });
      bar.append(dismiss);
      button.append(bar);
    }
    if (row.said !== undefined) {
      const said = page.createElement("span");
      said.className = "zoom-doc-said";
      said.id = `zoom-doc-said-${row.name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
      said.textContent = row.said;
      button.setAttribute("aria-describedby", said.id);
      button.append(said);
    }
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
    if (row.copies?.length) {
      const notice = page.createElement("details");
      notice.className = "zoom-doc-copy";
      const summary = page.createElement("summary");
      summary.textContent = "Local copies";
      notice.append(summary);
      for (const name of row.copies) {
        const open = page.createElement("button");
        open.type = "button";
        open.textContent = name;
        open.addEventListener("click", () => onOpen(name));
        notice.append(open);
      }
      entry.append(notice);
    }
    // NO ACT ON THE ROW. Archiving used to be a word revealed here on hover, and it cost every
    // row the width of that word: the current record's title was truncated to make room for an
    // operation almost nobody performs. The act moved to the record's own menu in the top bar
    // (`record-menu.ts`), where it sits beside the thing it acts on. A list of records reads as
    // a list of records; `head` stays a flex line because the outline still hangs below it.
    if (row.current && outline !== undefined) {
      const nested = page.createElement("nav");
      nested.className = "zoom-doc-outline";
      nested.setAttribute("aria-label", `Outline for ${row.title}`);
      renderOutline(nested, outline.entries, null, outline.onOpen);
      entry.append(nested);
    }
    return entry;
  };

  // ONE FLAT LIST UNLESS `shelf.zettel` SAYS OTHERWISE. A shelf with no arrangement draws exactly
  // what it drew before sections existed -- the absence of an arrangement is not an empty one.
  if (sections === undefined) {
    host.replaceChildren(...opener, ...rows.map(entryFor));
  } else {
    const byName = new Map(rows.map((row) => [row.name, row]));
    const parts: HTMLElement[] = [];
    for (const section of sections.sections) {
      const members = section.records.flatMap((name) => {
        const row = byName.get(name);
        return row === undefined ? [] : [row];
      });
      if (members.length === 0) continue;
      const shut = sections.collapsed.has(section.name);
      const block = page.createElement("div");
      block.className = "zoom-doc-section";

      const head = page.createElement("div");
      head.className = "zoom-doc-section-head";
      const label = page.createElement("span");
      label.className = "zoom-doc-section-label";
      label.textContent = section.name;
      // THE CARET IS NOT DRAWN AT REST -- CSS reveals it on hover and keyboard focus. It is a
      // button at all times, so the keyboard reaches it and its state is announced.
      const caret = page.createElement("button");
      caret.type = "button";
      caret.className = "zoom-doc-caret";
      caret.setAttribute("aria-expanded", shut ? "false" : "true");
      caret.setAttribute("aria-label", `${shut ? "Expand" : "Collapse"} ${section.name}`);
      caret.addEventListener("click", () => sections.onCollapse(section.name, !shut));
      head.append(label, caret);

      if (shut) {
        // A CLOSED SECTION STILL SAYS WHAT IS INSIDE IT. Hiding rows must not hide news, so the
        // members' marks roll up onto the label -- the strongest one, and any obligation.
        const count = page.createElement("span");
        count.className = "zoom-doc-section-count";
        count.textContent = String(members.length);
        head.append(count);
        const rolled = rollUp(
          members.map((row): Mark => row.mark ?? "quiet"),
          members.map((row) => row.owed),
        );
        if (rolled.mark === "new" || rolled.mark === "changed") {
          const mark = page.createElement("span");
          mark.className = `zoom-doc-mark zoom-doc-mark-${rolled.mark}`;
          mark.setAttribute("aria-label", rolled.mark === "new" ? "New" : "Changed");
          head.append(mark);
        }
        if (rolled.waiting) {
          const dot = page.createElement("span");
          dot.className = "zoom-doc-dot";
          dot.setAttribute("aria-label", "waiting on you");
          head.append(dot);
        }
      }

      block.append(head);
      if (!shut) for (const row of members) block.append(entryFor(row));
      parts.push(block);
    }

    const loose = sections.ungrouped.flatMap((name) => {
      const row = byName.get(name);
      return row === undefined ? [] : [entryFor(row)];
    });
    if (loose.length > 0) {
      const block = page.createElement("div");
      block.className = "zoom-doc-ungrouped";
      block.append(...loose);
      parts.push(block);
    }
    host.replaceChildren(...opener, ...parts);
  }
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
  const caret = page.createElementNS("http://www.w3.org/2000/svg", "svg");
  caret.setAttribute("class", "zoom-doc-caret");
  caret.setAttribute("viewBox", "0 0 12 12");
  caret.setAttribute("aria-hidden", "true");
  const chevron = page.createElementNS("http://www.w3.org/2000/svg", "path");
  chevron.setAttribute("d", "M4 2 8 6 4 10");
  caret.append(chevron);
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
    // RESTORE LEFT WITH ARCHIVE, for the same reason and to keep one answer rather than two:
    // opening an archived record is what a person does before wanting it back, and the record
    // menu then offers exactly that. This group is for FINDING what was put away, not for acting
    // on it.
    entry.append(button);
    host.append(entry);
  }
};
