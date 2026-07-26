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
  seats: () => readonly string[],
): MentionMenu => {
  let el: HTMLElement | null = null;
  let matches: readonly string[] = [];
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
    matches.forEach((seat, i) => {
      const b = field.ownerDocument.createElement("button");
      b.type = "button";
      b.className = i === active ? "active" : "";
      b.textContent = seat;                            // textContent only — no innerHTML path here
      b.onmousedown = (e) => { e.preventDefault(); };  // keep the caret; the click does the work
      b.onclick = () => pick(seat);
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
    matches = seats().filter((s) => s.toLowerCase().startsWith(needle)).slice(0, 8);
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
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[active]!); return true; }
      return false;
    },
    destroy: (): void => {
      field.removeEventListener("input", refresh);
      field.removeEventListener("blur", close);
      close();
    },
  };
};
