import { agentColor } from "./attribution.ts";
import { initialOf } from "./presence.ts";

// The composer's `@` menu. Knows nothing about the record: it is handed a seat supplier and it
// edits a textarea's text. Minting happens later, at submit, in Client.reply — so what this
// inserts is the literal `@seat` string, exactly as if it had been typed.
//
// `handleKey` is deliberately a FUNCTION the composer calls first, not a capture-phase listener:
// the composer's own `onkeydown` (Enter sends) is a property handler registered at construction,
// and listener order on the same element would decide the race. Asking the menu first makes the
// precedence explicit and testable.
export interface MentionMenu {
  handleKey(e: KeyboardEvent): boolean;   // true = consumed; the composer must not act on it
  destroy(): void;
}

/** A seat the composer may mention, and whether it is connected to the butler right now. */
export interface MentionableSeat {
  readonly seat: string;
  readonly present: boolean;
}

// The mentionable set, ordered so the useful answer is the obvious one.
//
// Two sources, deliberately kept apart until here: `roster` is the butler's live presence (who is
// connected RIGHT NOW), `inDoc` is the record's authorship history (who has ever written). The
// menu used to be their union, sorted alphabetically — which put `import/html`, silent for
// months, above the one agent actually listening. Presence is very nearly the same fact as "will
// wake up when mentioned", since a watching agent holds an SSE connection to say so.
//
// Self is dropped: you are always present, so under a present-first order your own seat would
// head every menu you ever open — the one seat you never need to summon, in the best slot. This
// is a MENU filter only. `main.ts` keeps a separate, self-inclusive set for the seats
// `Client.reply` mints against at submit, or a hand-typed `@julian` would quietly fail to become
// a mention.
//
// An empty roster (butler down, or still connecting) degrades to exactly the old behaviour: every
// seat, plain alphabetical.
export const mentionableFrom = (
  roster: readonly string[],
  inDoc: readonly string[],
  self: string,
): readonly MentionableSeat[] => {
  const here = new Set(roster);
  return [...new Set([...roster, ...inDoc])]
    .filter((seat) => seat !== self)
    .map((seat) => ({ seat, present: here.has(seat) }))
    .sort((a, b) => Number(b.present) - Number(a.present) || a.seat.localeCompare(b.seat));
};

// The active `@query` immediately before the caret, or null. The query may contain anything a
// seat may contain (`/`, `-`), so it ends only at whitespace — and the `@` must sit at a word
// boundary, which is what keeps `julian@…` an email address.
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

// Which way the menu opens. ABOVE by default — it must not cover the words you are typing — but
// a composer sitting near the top of the viewport leaves no room above it, and the menu then
// paints off-screen entirely. That is not hypothetical: verified in a real browser, a 7-seat
// roster made a 187px menu whose top landed at y = -40. jsdom cannot see this (every rect is
// zero), so the DECISION is extracted here where it can be pinned, and the browser check
// confirms only the wiring.
export const menuPlacement = (fieldTop: number, menuHeight: number, margin = 4): "above" | "below" =>
  fieldTop - menuHeight < margin ? "below" : "above";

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
    close();
    field.focus();
  };

  const paint = (): void => {
    if (!el) {
      el = field.ownerDocument.createElement("div");
      el.className = "mention-menu";
      host.appendChild(el);
    }
    el.textContent = "";
    matches.forEach((s, i) => {
      const b = field.ownerDocument.createElement("button");
      b.type = "button";
      b.className = [i === active ? "active" : "", s.present ? "present" : ""].filter(Boolean).join(" ");
      // The monogram is rendered for absent seats too — an empty square keeps the names aligned
      // in one column, so presence reads as colour appearing rather than the row shifting.
      const mono = field.ownerDocument.createElement("span");
      mono.className = "monogram";
      mono.textContent = initialOf(s.seat);
      if (s.present) mono.style.color = agentColor(s.seat);
      const name = field.ownerDocument.createElement("span");
      name.className = "name";
      name.textContent = s.seat;                       // textContent only — no innerHTML path here
      b.append(mono, name);
      b.title = s.present ? `${s.seat} — here now` : s.seat;
      b.onmousedown = (e) => { e.preventDefault(); };  // keep the caret; the click does the work
      b.onclick = () => pick(s.seat);
      el!.appendChild(b);
    });
    // Placement is measured AFTER the items exist, because the height depends on how many seats
    // matched. `.below` is the flip; the default (CSS) opens upward.
    const place = menuPlacement(field.getBoundingClientRect().top, el.getBoundingClientRect().height);
    el.classList.toggle("below", place === "below");
  };

  const refresh = (): void => {
    const q = activeQuery(field);
    if (!q) { close(); return; }
    const needle = q.query.toLowerCase();
    matches = seats().filter((s) => s.seat.toLowerCase().startsWith(needle)).slice(0, 8);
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
    destroy: (): void => {
      field.removeEventListener("input", refresh);
      field.removeEventListener("blur", close);
      close();
    },
  };
};
