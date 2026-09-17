// THE ACTS THAT BELONG TO THE OPEN RECORD, behind one disclosure.
//
// WHY THEY ARE NOT IN THE SIDEBAR. Archiving used to be a word on every row of the record list,
// revealed on hover. It cost every row the width of that word — the current record's title was
// truncated to make room for an act almost nobody performs ("Colophon's Immediate Ro…", measured
// in the running app, 2026-09-13) — and it put a rare operation in the place a reader looks most
// often. A list of records should read as a list of records.
//
// WHY RENAME IS NOT IN THE MENU BAR. It was, and Julian could not find it: "that is really hard
// to find and unintuitive why is it not just part of the tauri app?" The answer is that the SHEET
// is the app and has to be — moving a directory is a native act, and the desktop process is the
// trusted door (board row 130) — but that argument is about who PERFORMS the move, never about
// where you press. So the control joins the record's other act, and the page only ever ASKS: the
// native sheet still confirms, and the page never supplies the new name.
//
// ESCAPE IS BORROWED, NOT TAKEN. This page has a two-party Escape handshake — `main.ts`'s level
// router and `select.ts`'s float both bail on `defaultPrevented` — and a third listener that
// consumed Escape unconditionally broke it silently once already. So this one listens in the
// CAPTURE phase and calls preventDefault ONLY while the menu is open. Closed, it is not in the
// conversation at all: one keypress closes this menu or changes level, never both.

import { keysFor, matchShortcut, shortcutFor, shortcutTooltip, type ShortcutId } from "../../shortcuts.ts";

export interface RecordMenuOptions {
  readonly host: HTMLElement;
  /** Put the open record away, or take it back. The menu never learns the claim's shape. */
  readonly setArchived: (archived: boolean) => void;
  /**
   * Ask the desktop app to open its rename sheet, or `null` where there is no app to ask.
   *
   * NULL IS A STATE, NOT AN ABSENCE TO PAPER OVER. In a browser there is no native door and no
   * honest way to move a folder, so the act says so rather than disappearing — a key that is
   * advertised must have a control, and a control that cannot act must explain itself.
   */
  readonly trash?: (() => void) | null;
  readonly rename: (() => void) | null;
  readonly people?: () => void;
  readonly win: Window;
}

export interface RecordMenu {
  /** `archived` decides what the first act offers; `hidden` hides it away from a record. */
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
  sheet.hidden = true; sheet.inert = true;

  /** One act, named where it lives, with its key on it — GATE 8's rule, not this file's choice. */
  const itemFor = (id: ShortcutId): HTMLButtonElement => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-record-menu-item";
    button.setAttribute("role", "menuitem");
    button.dataset["shortcutHome"] = id;
    button.setAttribute("aria-keyshortcuts", shortcutFor(id).ariaKeyShortcuts);
    const key = page.createElement("span");
    key.className = "zoom-record-menu-key";
    key.setAttribute("aria-hidden", "true");
    // What this machine presses, not the canonical cross-platform spelling.
    key.textContent = keysFor(id);
    const label = page.createElement("span");
    button.append(label, key);
    sheet.append(button);
    return button;
  };

  /**
   * Give an act its words — in the control's text AND in its accessible description.
   *
   * The visible hint beside the label is `aria-hidden`, because a screen reader reading "Cmd slash
   * Ctrl plus Alt plus A" as prose is noise; `shortcutTooltip` is what GATE 8 reads, and going
   * through it rather than composing the string here is what stops a control naming its key in a
   * shape the gate does not recognise.
   */
  const name = (button: HTMLButtonElement, id: ShortcutId, text: string): void => {
    button.firstElementChild!.textContent = text;
    button.title = shortcutTooltip(id, text);
  };

  const archiveAct = itemFor("archive-record");
  const renameAct = itemFor("rename-record");
  name(renameAct, "rename-record", "Rename this record…");
  if (opts.people) {
    const people = page.createElement("button");
    people.type = "button"; people.className = "zoom-record-menu-item";
    people.setAttribute("role", "menuitem"); people.textContent = "People…";
    people.addEventListener("click", () => { close(); opts.people!(); });
    sheet.prepend(people);
  }
  if (opts.rename === null) {
    // ARIA-DISABLED, NOT `disabled`. A disabled button cannot be focused and is skipped by screen
    // readers, so the one reader who most needs the explanation is the one who cannot reach it --
    // and the key advertised on it would have nowhere to land. This stays reachable and says why.
    renameAct.setAttribute("aria-disabled", "true");
    renameAct.title = `${renameAct.title}\nRenaming a record's folder needs the Colophon desktop app.`;
  }

  const wrap = page.createElement("div");
  wrap.className = "zoom-record-menu-wrap";
  wrap.append(trigger, sheet);
  host.append(wrap);

  if (opts.trash) {
    const trash = page.createElement("button");
    trash.type = "button";
    trash.className = "zoom-record-menu-item";
    trash.setAttribute("role", "menuitem");
    trash.textContent = "Move to Trash…";
    trash.addEventListener("click", () => { close(); trigger.focus(); opts.trash?.(); });
    sheet.append(trash);
  }

  let archived = false;

  const close = (): boolean => {
    if (sheet.hidden) return false;
    sheet.hidden = true; sheet.inert = true;
    trigger.setAttribute("aria-expanded", "false");
    return true;
  };

  const open = (focus: HTMLButtonElement = archiveAct): void => {
    if (wrap.hidden) return;
    sheet.hidden = false; sheet.inert = false;
    trigger.setAttribute("aria-expanded", "true");
    focus.focus();
  };

  trigger.addEventListener("click", () => { if (sheet.hidden) open(); else close(); });
  archiveAct.addEventListener("click", () => {
    close();
    trigger.focus();
    opts.setArchived(!archived);
  });
  renameAct.addEventListener("click", () => {
    if (opts.rename === null) return;
    close();
    trigger.focus();
    opts.rename();
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    // THE KEYS FIRE THE ACTS, NOT THE MENU. A shortcut that only opened the menu would advertise
    // "archive this record" and perform "show me a list" — which is the defect board row 122 was
    // filed for. A disabled act is the one exception: its key opens the menu, where the control
    // says why it cannot run.
    if (!wrap.hidden && !event.defaultPrevented) {
      if (matchShortcut("archive-record", event)) {
        event.preventDefault();
        close();
        opts.setArchived(!archived);
        return;
      }
      if (matchShortcut("rename-record", event)) {
        event.preventDefault();
        if (opts.rename === null) open(renameAct); else opts.rename();
        return;
      }
    }
    if (sheet.hidden || event.key !== "Escape") return;
    event.preventDefault();
    close();
    trigger.focus();
  };
  // Clicking anywhere else is a dismissal — and never also an activation of what was clicked,
  // because a menu that eats the next click teaches a reader to click twice everywhere.
  const onPointerDown = (event: Event): void => {
    if (sheet.hidden || wrap.contains(event.target as Node)) return;
    close();
  };
  win.document.addEventListener("keydown", onKeyDown, true);
  win.document.addEventListener("pointerdown", onPointerDown, true);

  return {
    render: ({ archived: next, hidden }) => {
      archived = next;
      // ONE ACT, NAMED FOR WHAT IT DOES NEXT. "Archive"/"Restore" rather than a checkbox: the
      // record is in one of two states and the act offers the other one.
      name(archiveAct, "archive-record", next ? "Restore this record" : "Archive this record");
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
