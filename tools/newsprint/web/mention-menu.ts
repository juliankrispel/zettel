import { agentColor } from "@zettel/marginalia";

export interface MentionMenu {
  handleKey(e: KeyboardEvent): boolean;
  refresh(): void;
  destroy(): void;
}

export interface MentionableSeat {
  readonly seat: string;
  readonly present: boolean;
}

export const initialOf = (seat: string): string =>
  (seat.split("/").at(-1)?.[0] ?? seat[0] ?? "?").toUpperCase();

// The @ menu lists seats on the butler roster right now plus seats with a live working claim.
// A one-shot watcher disconnects before doing assigned work, but its claim deliberately keeps
// the seat visible; omitting that same seat here made the visible collaborator impossible to
// steer until it happened to write its first transaction. Record authorship feeds send-time
// minting separately; historical authors stay reachable by hand-typing `@seat`, without
// cluttering autocomplete.
export const mentionableFrom = (
  roster: readonly string[],
  working: readonly string[],
  self: string,
): readonly MentionableSeat[] => {
  const present = new Set(roster);
  return [...new Set([...roster, ...working])]
    .filter((seat) => seat !== self)
    .map((seat) => ({ seat, present: present.has(seat) }))
    .sort((a, b) => Number(b.present) - Number(a.present) || a.seat.localeCompare(b.seat));
};

// Which way the menu opens. Above by default so it does not cover the words being typed; flip
// when the viewport leaves no room on that side, and pick the side with more space when neither
// fits the full menu height (scroll handles the overflow).
export const menuPlacement = (
  fieldTop: number,
  fieldBottom: number,
  menuHeight: number,
  viewportHeight: number,
  margin = 4,
): "above" | "below" => {
  const spaceAbove = fieldTop - margin;
  const spaceBelow = viewportHeight - fieldBottom - margin;
  if (spaceAbove >= menuHeight) return "above";
  if (spaceBelow >= menuHeight) return "below";
  return spaceBelow > spaceAbove ? "below" : "above";
};

const activeQuery = (field: HTMLTextAreaElement): { at: number; query: string } | null => {
  const caret = field.selectionStart ?? 0;
  const head = field.value.slice(0, caret);
  const at = head.lastIndexOf("@");
  if (at < 0) return null;
  const query = head.slice(at + 1);
  if (/\s/.test(query)) return null;
  const prev = at === 0 ? undefined : head[at - 1];
  if (prev !== undefined && /[\p{L}\p{N}]/u.test(prev)) return null;
  return { at, query };
};

const seatTail = (seat: string): string => seat.split("/").at(-1) ?? seat;

const rankMatch = (seat: string, query: string): number | null => {
  if (query === "") return 0;
  const full = seat.toLowerCase();
  const tail = seatTail(seat).toLowerCase();
  if (full.startsWith(query)) return 0;
  if (tail.startsWith(query)) return 1;
  if (full.includes(query)) return 2;
  return null;
};

export const attachMentionMenu = (
  field: HTMLTextAreaElement,
  host: HTMLElement,
  seats: () => readonly MentionableSeat[],
): MentionMenu => {
  let el: HTMLElement | null = null;
  let matches: readonly MentionableSeat[] = [];
  let active = 0;

  const close = (): void => { el?.remove(); el = null; matches = []; active = 0; };

  const pick = (seat: string): void => {
    const q = activeQuery(field);
    if (!q) { close(); return; }
    const caret = field.selectionStart ?? 0;
    const insert = `@${seat} `;
    field.value = field.value.slice(0, q.at) + insert + field.value.slice(caret);
    const end = q.at + insert.length;
    field.selectionStart = end;
    field.selectionEnd = end;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    field.focus();
  };

  const paint = (): void => {
    if (!el) {
      el = field.ownerDocument.createElement("div");
      el.className = "mention-menu";
      el.setAttribute("role", "listbox");
      el.setAttribute("aria-label", "mention seats");
      host.appendChild(el);
    }
    el.textContent = "";
    matches.forEach((s, i) => {
      const b = field.ownerDocument.createElement("button");
      b.type = "button";
      b.className = [i === active ? "active" : "", s.present ? "present" : ""].filter(Boolean).join(" ");
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(i === active));
      const mono = field.ownerDocument.createElement("span");
      mono.className = "monogram";
      mono.textContent = initialOf(s.seat);
      if (s.present) mono.style.setProperty("--agent-color", agentColor(s.seat));
      const name = field.ownerDocument.createElement("span");
      name.className = "name";
      name.textContent = s.seat;
      b.append(mono, name);
      b.setAttribute("aria-label", s.present ? `${s.seat} - here now` : `${s.seat} - working`);
      b.onmousedown = (e) => { e.preventDefault(); };
      b.onclick = () => pick(s.seat);
      el!.appendChild(b);
    });
    const fieldRect = field.getBoundingClientRect();
    const menuHeight = el.getBoundingClientRect().height;
    const viewportHeight = field.ownerDocument.defaultView?.innerHeight ?? 0;
    const place = menuPlacement(fieldRect.top, fieldRect.bottom, menuHeight, viewportHeight);
    el.classList.toggle("below", place === "below");
    const available = place === "above"
      ? fieldRect.top - 4
      : viewportHeight - fieldRect.bottom - 4;
    el.style.maxHeight = `${Math.max(0, Math.min(viewportHeight * 0.4, available))}px`;
  };

  const refresh = (): void => {
    const q = activeQuery(field);
    if (!q) { close(); return; }
    const needle = q.query.toLowerCase();
    matches = seats()
      .map((s) => ({ seat: s, rank: rankMatch(s.seat, needle) }))
      .filter((s): s is { seat: MentionableSeat; rank: number } => s.rank !== null)
      .sort((a, b) =>
        a.rank - b.rank ||
        a.seat.seat.localeCompare(b.seat.seat))
      .map((s) => s.seat);
    if (matches.length === 0) { close(); return; }
    if (active >= matches.length) active = 0;
    paint();
  };

  field.addEventListener("input", refresh);
  field.addEventListener("blur", close);

  return {
    handleKey: (e: KeyboardEvent): boolean => {
      if (!el || matches.length === 0) return false;
      if (e.key === "Escape") { e.preventDefault(); close(); return true; }
      if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % matches.length; paint(); return true; }
      if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + matches.length) % matches.length; paint(); return true; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[active]!.seat); return true; }
      return false;
    },
    refresh,
    destroy: () => {
      field.removeEventListener("input", refresh);
      field.removeEventListener("blur", close);
      close();
    },
  };
};
