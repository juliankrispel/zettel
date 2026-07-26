import { attributesAt, type Doc } from "@zettel/model";
import { readGlosses } from "@zettel/marginalia";

// The gloss-family mark types, mirroring mark-decorations.ts's MARK_CLASS entries that carry
// the `.gloss` class. Both forms are read here: LEGACY (the mark's value IS the slip string —
// all 25 gloss-family marks in the live record) and ISLAND (the value is a gloss island's
// handle, and the words live in that island's body).
const GLOSS_TYPES = ["gloss", "xrefgloss"] as const;

export const glossTextAt = (doc: Doc, off: number, bodyByHandle?: ReadonlyMap<string, string>): string | undefined => {
  const attrs = attributesAt(doc, off) as Record<string, unknown>;
  for (const t of GLOSS_TYPES) {
    const v = attrs[t];
    if (v === undefined) continue;
    const s = String(v);
    // A handle hit means the island form; anything else is a literal slip string. An island
    // whose body is empty still reads as the island form (`""`), never as its own handle.
    return bodyByHandle?.get(s) ?? s;
  }
  return undefined;
};

// handle -> body words, for the island form. Read from the FULL doc: a gloss island lives in
// the marginalia region, never in the anchored block's own sub-doc (gloss-command.ts appends it
// at doc end), so a region editor can only ever see the handle.
//
// `showDeleted: true` on purpose, and it is what makes `glossTextAt`'s two forms separable: with
// EVERY gloss island in the map, live or retracted, a value the map does not know is definitively
// a legacy literal slip string rather than a handle we simply failed to look up. A retracted
// gloss no longer reaches this map anyway — its anchor mark is retired, and region-doc.ts now
// carries `remove` ops into the sub-doc, so the span is not painted at all.
export const glossBodies = (full: Doc): ReadonlyMap<string, string> =>
  new Map(readGlosses(full, { showDeleted: true }).map((g) => [g.handle, g.bodyText]));

// Plain-text index of `node`'s first character within `host`, walking text nodes in document
// order — the exact inverse of region-editors.ts's `domTextPoint`, and the same mapping its
// `writeRegionSelection` uses in the other direction.
export const textIndexOf = (host: HTMLElement, node: Node): number | null => {
  let acc = 0;
  const wk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let n = wk.nextNode(); n; n = wk.nextNode()) {
    if (node.contains(n)) return acc;
    acc += (n as Text).length;
  }
  return null;
};

// ---- the slip engine for editor-mounted glosses --------------------------------------------
// chrome.html's own gloss engine (its `querySelectorAll('.gloss').forEach(...)` IIFE) binds
// listeners PER ELEMENT at script-run time and reads the words out of `data-g`. Neither
// survives a region editor: `mountAll()` empties the region and re-renders it from the model,
// so the bound spans are gone and the decoration spans that replace them carry a className and
// nothing else (`Decoration` is `{from,to,className}` — projection/src/segment.ts:27). Worse,
// the editor re-renders a block's inline subtree on every keystroke, so any per-element
// binding would be lost again on the next character typed.
//
// So editor-mounted glosses get a DELEGATED engine (one listener on the page element, immune
// to re-render) that resolves the words from the MODEL at event time instead of from an
// attribute. It deliberately handles only spans inside a `contenteditable="true"` region —
// chrome.html still owns every read-only gloss on the page, and is the published behaviour
// this mirrors. Nothing here may edit chrome.html: it is the publish path's own chrome, held
// byte-identical by the golden gate.
const TAP_SAFE_MS = 400; // mirrors chrome.html: a tap fires focus (which shows) then click

type Slips = { destroy(): void };

export const mountGlossSlips = (
  pageEl: HTMLElement,
  textFor: (span: HTMLElement) => string | undefined,
  now: () => number = () => performance.now(),
): Slips => {
  // Re-found on EVERY use, never captured. main.ts's `runHomepageScript()` removes #glosscard
  // and chrome.html's IIFE appends a fresh one on every render, so a captured element is
  // detached within milliseconds of the first render — the engine would then write words into
  // a node that is no longer in the document, silently. (Found in a real browser; pinned.)
  const cardEl = (): HTMLElement => {
    const found = document.getElementById("glosscard");
    if (found) return found;
    const c = document.createElement("div");
    c.id = "glosscard";
    c.setAttribute("role", "note");
    document.body.appendChild(c);
    return c;
  };
  let cur: HTMLElement | null = null;
  let shownAt = 0;

  // Placement mirrors chrome.html's `place`: prefer the paragraph's right margin, then left,
  // then below, then above; first candidate that fits wins, cross-axis always clamped.
  const GAP = 14, PAD = 16;
  const place = (g: HTMLElement, card: HTMLElement): void => {
    const r = g.getBoundingClientRect();
    const w = card.offsetWidth, h = card.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const cx = (x: number): number => Math.max(PAD, Math.min(x, vw - w - PAD));
    const cy = (y: number): number => Math.max(PAD, Math.min(y, vh - h - PAD));
    const pr = (g.closest("p") ?? g).getBoundingClientRect();
    const mx = Math.max(r.right, pr.right) + GAP;
    let x: number, y: number;
    if (mx + w <= vw - PAD) { x = mx; y = cy(r.top - 4); }
    else if (r.left - GAP - w >= PAD) { x = r.left - GAP - w; y = cy(r.top - 4); }
    else if (r.bottom + GAP + h <= vh - PAD) { x = cx(r.left); y = r.bottom + GAP; }
    else { x = cx(r.left); y = Math.max(PAD, r.top - GAP - h); }
    card.style.left = `${x + window.scrollX}px`;
    card.style.top = `${y + window.scrollY}px`;
  };

  const show = (g: HTMLElement): void => {
    const words = textFor(g);
    if (words === undefined) return; // a .gloss we can't resolve stays silent rather than showing an empty card
    const card = cardEl();
    cur = g;
    shownAt = now();
    card.textContent = words;
    place(g, card);
    card.classList.add("on");
    g.setAttribute("aria-describedby", "glosscard");
  };
  const hide = (): void => {
    if (!cur) return;
    cur.removeAttribute("aria-describedby");
    cur = null;
    cardEl().classList.remove("on");
  };

  // The one span this engine owns for a given event target: a `.gloss` inside a MOUNTED region
  // editor. Everything else (read-only newsprint) is chrome.html's.
  const ownedSpan = (target: EventTarget | null): HTMLElement | null => {
    const el = target instanceof Element ? target : null;
    const g = el?.closest<HTMLElement>(".gloss") ?? null;
    if (!g || !pageEl.contains(g)) return null;
    return g.closest("[contenteditable='true']") ? g : null;
  };

  // One gloss can render as SEVERAL adjacent spans: a decoration class change (e.g. `em` over
  // part of the glossed phrase) ends the run, so `gloss` / `em gloss` / `gloss` come out as
  // siblings. Nothing in the DOM says they are the same gloss — but their resolved words do, and
  // that is the only thing the card shows. So "the pointer is still inside the same gloss" means
  // "the span it moved to resolves to the same words", which also covers a genuinely nested
  // child. Without this the card blinks off and on mid-phrase.
  const sameGloss = (a: HTMLElement | null, b: HTMLElement | null): boolean =>
    a !== null && b !== null && textFor(a) !== undefined && textFor(a) === textFor(b);

  const onOver = (e: Event): void => {
    const g = ownedSpan(e.target);
    if (!g || g === cur) return;
    if (sameGloss(g, cur)) { cur = g; return; } // same gloss, next piece: keep the card exactly where it is
    show(g);
  };
  const onOut = (e: Event): void => {
    const g = ownedSpan(e.target);
    if (!g) return;
    const to = (e as MouseEvent).relatedTarget;
    const next = to instanceof Element ? to.closest<HTMLElement>(".gloss") : null;
    if (next !== null && (next === g || sameGloss(next, g))) return; // never left this gloss
    hide();
  };
  const onClick = (e: Event): void => {
    const card = cardEl();
    const g = ownedSpan(e.target);
    if (!g) { if (!card.contains(e.target as Node)) hide(); return; }
    e.stopPropagation();
    (cur === g && card.classList.contains("on") && now() - shownAt > TAP_SAFE_MS) ? hide() : show(g);
  };
  const onScroll = (): void => hide();

  pageEl.addEventListener("mouseover", onOver);
  pageEl.addEventListener("mouseout", onOut);
  document.addEventListener("click", onClick);
  window.addEventListener("scroll", onScroll, { passive: true });

  return {
    destroy(): void {
      hide();
      pageEl.removeEventListener("mouseover", onOver);
      pageEl.removeEventListener("mouseout", onOut);
      document.removeEventListener("click", onClick);
      window.removeEventListener("scroll", onScroll);
    },
  };
};
