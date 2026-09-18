// The composer's live `@` menu: which seats are offerable, which token the caret is standing in,
// and the dropdown that lists them.
//
// WHAT IS REUSED AND WHAT IS BUILT. The DERIVATION is entirely `web/mention-menu.ts`'s and is
// imported, not copied -- `mentionableFrom` composes the butler roster, seats holding a live
// working claim and seats that have written in the record, and `matchingMentionSeats` ranks them
// against a query. That module is pure (no DOM, no Preact) and is already legitimately in this
// page's graph: `topbar.ts:8` and `sidebar.ts:25` both import `initialOf` from it. Reusing it is
// what keeps "a seat is never mentionable-but-undiscoverable" one sentence in one place rather
// than two implementations that agree until they don't.
//
// What is built here is the LIST ITSELF -- eleven elements of plain DOM. The classic surface's
// dropdown is a Preact component inside `composer-view.tsx` and arrives only with the whole
// composer view; this page renders no Preact of its own, and a menu is not a reason to start.

import {
  matchingMentionSeats, menuPlacement, type MentionableSeat,
} from "../../../mention-menu.ts";
import { paintSeatInitial } from "../../../seat-avatars.ts";

/** The `@token` the caret is standing in the middle of. */
export interface MentionQuery {
  /** Offset of the `@` itself, in the same space as `head`. */
  readonly at: number;
  /** What has been typed after it, possibly empty. */
  readonly query: string;
}

/**
 * The active mention token in `head` -- everything before the caret -- or null.
 *
 * PURE, AND SEPARATE FROM THE CARET READ ON PURPOSE. The DOM half below is three lines of Range
 * arithmetic that jsdom is unreliable about; this is the half with the rules in it, and a rule
 * with a decision table deserves a test that does not have to stand up a selection to run.
 *
 * THE BOUNDARY RULE IS `mentions.ts`'s, RESTATED IN THE SAME WORDS. `@` only opens a menu at a
 * word boundary -- start of text, or after a non-alphanumeric -- which is what keeps
 * `julian@example.com` an email address rather than a summons, exactly as `parseMentions` will
 * decide again at send time. If these two disagreed, the menu would offer a completion the
 * tokenizer then refuses to mint, and the reply would go out with a literal `@nik` in it.
 */
export const mentionQueryIn = (head: string): MentionQuery | null => {
  const at = head.lastIndexOf("@");
  if (at < 0) return null;
  const previous = at === 0 ? undefined : head[at - 1];
  if (previous !== undefined && /[\p{L}\p{N}]/u.test(previous)) return null;
  const query = head.slice(at + 1);
  // A space ends the token. Without this the menu would stay open across a whole sentence after
  // any stray `@`, matching seats against prose.
  if (/\s/.test(query)) return null;
  return { at, query };
};

/** Everything typed before the caret inside `host`, as one string, or null with no caret here. */
export const headBeforeCaret = (host: HTMLElement): string | null => {
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (selection === undefined || selection === null || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer)) return null;
  const before = range.cloneRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString();
};

export interface MentionMenu {
  /** Recompute from the live caret. Returns whether the menu is open afterwards. */
  refresh(): boolean;
  /** Open at the caret with an empty query -- what the bar's `@` button does after typing `@`. */
  isOpen(): boolean;
  /** Arrow keys and Enter/Tab while open. Returns true when the key was consumed. */
  handleKey(event: KeyboardEvent): boolean;
  close(): void;
  destroy(): void;
}

export interface MentionMenuOptions {
  /** Where the list is appended -- the composer's own box, so it positions against it. */
  readonly anchor: HTMLElement;
  /** The editable field the caret lives in. */
  readonly field: HTMLElement;
  readonly seats: () => readonly MentionableSeat[];
  /**
   * Replace `[at, caret)` with `@seat ` in the field. The composer owns this because only it holds
   * the editor whose `type()` produces an undoable edit; a menu that spliced DOM directly would
   * write text the model never saw. `grant` is true when the row picked was a "grant and mention"
   * offer (row 139): the composer keeps that name as text and grants on Send.
   */
  readonly lookup?: () => "loading" | "failed" | null;
  readonly canHire?: (name: string) => boolean;
  readonly hire?: (at: number, name: string) => void;
  readonly pick: (at: number, seat: string, grant: boolean) => void;
}

/** The line shown for a namespaced name nobody on this host has met (row 139). */
export const strangerLine = (name: string): string => `No agent named @${name}. Check the name, or ask the agent to introduce itself in Colophon.`;

export const mountMentionMenu = (opts: MentionMenuOptions): MentionMenu => {
  const doc = opts.anchor.ownerDocument;
  const list = doc.createElement("div");
  list.className = "zoom-mention-menu";
  list.id = `mention-menu-${crypto.randomUUID()}`;
  // Keep the rich reply a multiline textbox; its active descendant is in the controlled listbox.
  opts.field.setAttribute("role", "textbox");
  opts.field.setAttribute("aria-multiline", "true");
  opts.field.setAttribute("aria-autocomplete", "list");
  opts.field.setAttribute("aria-haspopup", "listbox");
  opts.field.setAttribute("aria-controls", list.id);
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Mention a seat");
  list.hidden = true; list.inert = true;
  opts.anchor.append(list);

  let matches: readonly (MentionableSeat & { hire?: boolean })[] = [];
  let active = 0;
  let at = -1;
  let dismissedHead: string | null = null;

  const close = (dismiss = true): void => {
    dismissedHead = dismiss ? headBeforeCaret(opts.field) : null;
    opts.field.removeAttribute("aria-activedescendant");
    opts.field.removeAttribute("aria-describedby");
    if (list.hidden) return;
    // Keep the last paint for the exit fade; inert prevents choosing a dismissed option.
    list.hidden = true; list.inert = true;
    matches = [];
    active = 0;
    at = -1;
  };

  const choose = (index: number): void => {
    const entry = matches[index];
    const from = at;
    // CLOSE BEFORE PICKING, NOT AFTER. `pick` types into the editor, which fires the input
    // listener that calls `refresh()` -- and refresh would reopen the menu on the token it has
    // just completed if the menu were still holding its query.
    close();
    if (entry !== undefined && from >= 0) {
      if (entry.hire) opts.hire?.(from, entry.seat);
      else opts.pick(from, entry.seat, entry.grant !== undefined);
    }
  };

  const position = (): void => {
    if (list.hidden) return;
    const box = opts.anchor.getBoundingClientRect();
    const viewHeight = doc.defaultView?.innerHeight ?? 0;
    const top = (doc.getElementById("zoom-topbar")?.getBoundingClientRect().bottom ?? 0) + 8;
    const bottom = viewHeight - 8;
    list.style.maxHeight = "";
    const place = menuPlacement(box.top - top, box.bottom - top,
      list.getBoundingClientRect().height, bottom - top);
    list.dataset["place"] = place;
    const available = place === "above" ? box.top - top - 4 : bottom - box.bottom - 4;
    list.style.maxHeight = `${Math.max(0, Math.min(220, viewHeight * 0.4, available))}px`;
  };
  const onScroll = (event: Event): void => {
    if (!list.contains(event.target as Node)) position();
  };
  doc.defaultView?.addEventListener("resize", position);
  doc.addEventListener("scroll", onScroll, true);

  /** Loading, failure, and unknown-name states are descriptions, not selectable people. */
  const paintNotice = (message: string): void => {
    const line = doc.createElement("div");
    line.className = "zoom-mention-stranger";
    line.textContent = message;
    list.setAttribute("role", "status");
    list.removeAttribute("aria-label");
    opts.field.setAttribute("aria-describedby", list.id);
    opts.field.removeAttribute("aria-activedescendant");
    list.replaceChildren(line);
    list.hidden = false; list.inert = false;
    position();
  };

  const paint = (): void => {
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Mention a seat");
    opts.field.removeAttribute("aria-describedby");
    list.replaceChildren(...matches.map((entry, index) => {
      const row = doc.createElement("button");
      row.type = "button";
      row.tabIndex = -1;
      row.id = `${list.id}-${entry.hire ? "hire" : "seat"}-${encodeURIComponent(entry.seat)}`;
      row.className = "zoom-mention-row";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === active));
      if (index === active) row.dataset["active"] = "";
      const disc = row.appendChild(doc.createElement("span"));
      disc.className = "zoom-mention-disc";
      disc.setAttribute("aria-hidden", "true");
      paintSeatInitial(disc, entry.seat);
      // PRESENT IS A FACT, NOT A STYLE. `mentionableFrom` sorts connected seats first and reports
      // which they are; saying so is what makes "this one is here right now" readable rather than
      // an ordering the reader has to infer.
      if (entry.present) disc.dataset["present"] = "";
      const name = row.appendChild(doc.createElement("span"));
      name.className = "zoom-mention-name";
      // A GRANT ROW SAYS WHAT SEND WILL DO (row 139): grant under the sender's seat, then mention.
      // It carries the seat's own one line so the person can tell `cc/perf` from `cc/perf-old`.
      if (entry.hire) {
        row.dataset["hire"] = "";
        name.textContent = entry.seat ? `Hire ${entry.seat}` : "Hire an agent…";
        const purpose = row.appendChild(doc.createElement("span"));
        purpose.className = "zoom-mention-purpose";
        purpose.textContent = "— an agent that answers when you name it";
      } else if (entry.grant !== undefined) {
        row.dataset["grant"] = "";
        name.textContent = `grant and mention ${entry.seat}`;
        const purpose = row.appendChild(doc.createElement("span"));
        purpose.className = "zoom-mention-purpose";
        purpose.textContent = `— ${entry.grant}`;
        purpose.title = entry.grant;
      } else {
        name.textContent = `@${entry.seat}`; // the whole seat: `@cc` for `cc/perf` read as stripped
      }
      name.title = entry.seat;
      // Pick on mousedown before the caret moves. A synthetic click also lets assistive
      // technology activate the option; close() makes a subsequent pointer click a no-op.
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        choose(index);
      });
      row.addEventListener("click", () => choose(index));
      return row;
    }));
    list.hidden = false; list.inert = false;
    position();
    // Scroll only the list, never the conversation or its sticky composer.
    const selected = list.children[active] as HTMLElement | undefined;
    if (selected) opts.field.setAttribute("aria-activedescendant", selected.id);
    if (selected !== undefined) {
      const row = selected.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (row.bottom > bounds.bottom - 4) list.scrollTop += row.bottom - bounds.bottom + 4;
      else if (row.top < bounds.top + 4) list.scrollTop -= bounds.top + 4 - row.top;
    }
  };

  const refresh = (): boolean => {
    const head = headBeforeCaret(opts.field);
    if (head !== null && head === dismissedHead) return false;
    dismissedHead = null;
    const query = head === null ? null : mentionQueryIn(head);
    if (query === null) {
      close(false);
      return false;
    }
    // GRANT OFFERS COME LAST, whatever the ranking says: the vocabulary's own rows are the seats
    // that are already here, and the last row is the one act that changes the record.
    const ranked = matchingMentionSeats(opts.seats(), query.query);
    const next: (MentionableSeat & { hire?: boolean })[] = [...ranked.filter((entry) => entry.grant === undefined), ...ranked.filter((entry) => entry.grant !== undefined)];
    const lookup = opts.lookup?.();
    if (!lookup && opts.hire && (opts.canHire?.(query.query) ?? true) && (query.query === "" || /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(query.query))
      && !opts.seats().some(entry => entry.seat === query.query || entry.seat.split("/")[0] === query.query)) {
      next.push({ seat: query.query, present: false, hire: true });
    }
    if (next.length === 0) {
      // A NAMESPACED name nobody has met gets the stranger line (row 139): nothing to pick, and
      // nothing is granted -- the seat introduces itself first. A bare name is a person, never a
      // stranger. Without a hire door, an unknown bare name closes the menu.
      if (lookup || query.query.includes("/")) {
        matches = [];
        at = query.at;
        paintNotice(lookup === "loading" ? "Loading people…" : lookup === "failed"
          ? "Couldn’t load people. Send will try again." : strangerLine(query.query));
        return true;
      }
      close(false);
      return false;
    }
    // The active row survives a keystroke that narrows the list, unless it narrowed past it.
    const keep = matches[active]?.seat;
    matches = next;
    at = query.at;
    const kept = keep === undefined ? -1 : next.findIndex((entry) => entry.seat === keep);
    active = kept < 0 ? 0 : kept;
    paint();
    return true;
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.isComposing || list.hidden) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return true;
    }
    if (matches.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
      paint();
      return true;
    }
    // ENTER PICKS RATHER THAN SENDS WHILE THE MENU IS OPEN, and this is the only place on the page
    // where Enter means something other than send. It is not an exception to the send rule so much
    // as the rule about what the caret is doing: a reader who has typed `@ni` and is looking at a
    // list is choosing from it, and sending there would post a half-typed seat name.
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      choose(active);
      return true;
    }
    return false;
  };

  return {
    refresh,
    isOpen: () => !list.hidden,
    handleKey,
    close,
    destroy: () => {
      close();
      doc.defaultView?.removeEventListener("resize", position);
      doc.removeEventListener("scroll", onScroll, true);
      list.remove();
      for (const attribute of ["role", "aria-multiline", "aria-autocomplete", "aria-haspopup", "aria-controls"])
        opts.field.removeAttribute(attribute);
    },
  };
};
