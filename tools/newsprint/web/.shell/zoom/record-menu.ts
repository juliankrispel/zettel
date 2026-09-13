// THE ACTS THAT BELONG TO THE OPEN RECORD, behind one disclosure.
//
// WHY THEY MOVED OUT OF THE SIDEBAR. Archiving used to be a word on every row of the record list,
// revealed on hover. It cost every row the width of the word — the current record's title was
// truncated to make room for an act almost nobody performs ("Colophon's Immediate Ro…", measured
// in the running app, 2026-09-13) — and it put a rare operation in the one place a reader looks
// most often. A list of records should read as a list of records.
//
// SO THE ACT SITS WITH THE THING IT ACTS ON. The record you are reading is the record you want to
// put away, and the top bar already names it. Progressive disclosure, in Julian's words: the menu
// is one quiet glyph at rest, and says what it can do only once asked.
//
// ESCAPE IS BORROWED, NOT TAKEN. This page has a two-party Escape handshake — `main.ts`'s level
// router and `select.ts`'s float both bail on `defaultPrevented` — and a third listener that
// consumed Escape unconditionally broke it silently once already. So this one listens in the
// CAPTURE phase and calls preventDefault ONLY while the menu is open. Closed, it is not in the
// conversation at all: one keypress closes this menu or changes level, never both.

export interface RecordMenuOptions {
  readonly host: HTMLElement;
  /** Put the open record away, or take it back. The menu never learns the claim's shape. */
  readonly setArchived: (archived: boolean) => void;
  readonly win: Window;
}

export interface RecordMenu {
  /** `archived` decides which single act the menu offers; `hidden` hides it away from a record. */
  render(state: { readonly archived: boolean; readonly hidden: boolean }): void;
  isOpen(): boolean;
  close(): boolean;
  destroy(): void;
}

export const mountRecordMenu = (opts: RecordMenuOptions): RecordMenu => {
  const { host, win } = opts;
  const page = host.ownerDocument;

  const trigger = page.createElement("button");
  trigger.type = "button";
  trigger.className = "zoom-record-menu-trigger";
  // A GLYPH WITH A NAME. The three dots are the affordance every desktop app spells this way, and
  // a reader who cannot see them is told what they open rather than left with "button".
  trigger.textContent = "⋯";
  trigger.setAttribute("aria-label", "Acts for this record");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");

  const sheet = page.createElement("div");
  sheet.className = "zoom-record-menu";
  sheet.setAttribute("role", "menu");
  sheet.hidden = true;

  const act = page.createElement("button");
  act.type = "button";
  act.className = "zoom-record-menu-item";
  act.setAttribute("role", "menuitem");
  sheet.append(act);

  const wrap = page.createElement("div");
  wrap.className = "zoom-record-menu-wrap";
  wrap.append(trigger, sheet);
  host.append(wrap);

  let archived = false;

  const close = (): boolean => {
    if (sheet.hidden) return false;
    sheet.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    return true;
  };

  const open = (): void => {
    sheet.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    // The menu holds one act, so there is nothing to arrow between: focus goes straight to it,
    // which is also what makes Enter-then-Enter the whole keyboard path.
    act.focus();
  };

  trigger.addEventListener("click", () => { if (sheet.hidden) open(); else close(); });
  act.addEventListener("click", () => {
    close();
    trigger.focus();
    opts.setArchived(!archived);
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (sheet.hidden || event.key !== "Escape") return;
    event.preventDefault();
    close();
    trigger.focus();
  };
  // Clicking anywhere else is a dismissal — and never also an activation of what was clicked,
  // because a menu that eats the next click teaches a reader to click twice everywhere.
  const onPointerDown = (event: PointerEvent): void => {
    if (sheet.hidden || wrap.contains(event.target as Node)) return;
    close();
  };
  win.document.addEventListener("keydown", onKeyDown, true);
  win.document.addEventListener("pointerdown", onPointerDown, true);

  return {
    render: ({ archived: next, hidden }) => {
      archived = next;
      // ONE ACT, NAMED FOR WHAT IT DOES NEXT. "Archive"/"Restore" rather than a checkbox: the
      // record is in one of two states and the menu offers the other one.
      act.textContent = next ? "Restore this record" : "Archive this record";
      wrap.hidden = hidden;
      if (hidden) close();
    },
    isOpen: () => !sheet.hidden,
    close,
    destroy: () => {
      win.document.removeEventListener("keydown", onKeyDown, true);
      win.document.removeEventListener("pointerdown", onPointerDown, true);
      wrap.remove();
    },
  };
};
