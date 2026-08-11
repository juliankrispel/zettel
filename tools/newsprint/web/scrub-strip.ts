// THE STRIP -- one tick per transaction, along the bottom of the reading.
//
// Colour is the agent, everywhere (agent-color.ts): the week reads as a braid. The strip states
// two absences rather than leaving them to be discovered (ADR 021): presence is paused while
// scrubbing, and the rail is showing threads at now rather than as they stood then.
import type { Tick } from "@zettel/marginalia";
import { formatClaimedTime } from "./attribution.ts";

export interface SlipDetail {
  readonly agent: string;
  readonly kind: string;
  readonly claimedTime: number | undefined;
}

export interface StripHandlers {
  readonly onScrubTo: (count: number) => void;
  readonly onExit: () => void;
  /** The slip's content for a tick, by log index. Wired to `logTxnAt` + `classifyTxnActivity`. */
  readonly slipFor: (index: number) => SlipDetail;
}

/**
 * The hover slip's text. The claimed time is LABELLED as claimed: `meta.time` is an unverified
 * assertion by whoever wrote the transaction (sneakernet-collab.md; attention.ts pin 1), so it may
 * describe and may never be presented as established fact.
 */
export const slipTextFor = (kind: string, agent: string, claimedTime: number | undefined): string =>
  claimedTime === undefined
    ? `${agent} — ${kind}`
    // `formatClaimedTime` returns `{ text, exact }` (attribution.ts:151), NOT a string.
    : `${agent} — ${kind} — claimed ${formatClaimedTime(claimedTime).text}`;

export const renderStrip = (
  into: HTMLElement,
  ticks: readonly Tick[],
  position: number,
  handlers: StripHandlers,
): void => {
  // Fix round 1, Minor-1 (elevated): every position change used to rebuild the WHOLE strip via
  // `replaceChildren`, which destroys and recreates every `<button data-tick>` -- including
  // whichever one currently holds focus. The owner's explicit ruling was that focus is a REAL
  // entry path, not a decorative one ("the scrubber is keyboard-driven by design, and a hover-
  // only slip makes the keyboard user scrub blind") -- as shipped, that path survived exactly
  // one arrow press: the very keystroke that moves the position also unfocuses the tick the
  // keyboard user was just reading. Captured BEFORE the rebuild, restored AFTER it, onto
  // whichever tick now matches `position` -- the same tick a hover would have shown next.
  const hadTickFocus = document.activeElement instanceof HTMLElement
    && into.contains(document.activeElement)
    && document.activeElement.hasAttribute("data-tick");

  const strip = document.createElement("div");
  strip.className = "scrub-strip";

  // The slip has TWO entry paths and both are real. Hover serves the pointer; FOCUS serves the
  // keyboard, because ←/→ scrubbing is the design's primary gesture and a hover-only slip makes the
  // keyboard user scrub blind.
  const slip = document.createElement("div");
  slip.className = "scrub-strip__slip";
  slip.setAttribute("data-scrub-slip", "");
  slip.hidden = true;
  const showSlip = (index: number): void => {
    const d = handlers.slipFor(index);
    slip.textContent = slipTextFor(d.kind, d.agent, d.claimedTime);
    slip.hidden = false;
  };

  const rail = document.createElement("div");
  rail.className = "scrub-strip__ticks";
  let current: HTMLElement | null = null;
  let first: HTMLElement | null = null;
  for (const t of ticks) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "scrub-strip__tick";
    el.setAttribute("data-tick", String(t.index));
    el.style.setProperty("--tick-color", t.color);
    // Scrubbing "to" a tick means seeing the document WITH that transaction applied.
    el.addEventListener("click", () => handlers.onScrubTo(t.index + 1));
    el.addEventListener("mouseenter", () => showSlip(t.index));
    el.addEventListener("focus", () => showSlip(t.index));
    if (t.index + 1 === position) current = el;
    first ??= el;
    rail.appendChild(el);
  }
  // ⚠️ POSITION 0 IS THE BASE DOCUMENT, AND NO TICK "IS" IT (final whole-branch review,
  // Important-3 -- the THIRD miss on one owner ruling). A tick marks the transaction it applies,
  // so `t.index + 1 === position` leaves position 0 with NO `[data-current]` at all. That is not a
  // cosmetic gap: the refocus below then no-ops, focus falls to `<body>`, and `hadTickFocus` reads
  // false for the REST OF THE SESSION -- so returning to position 1 does not restore focus either,
  // and the slip stays hidden forever after. Position 0 is one ArrowLeft from position 1; a
  // keyboard reader reaches it constantly and is scrubbing blind from that moment on.
  //
  // Falling back to the FIRST tick keeps a focus target -- and therefore the slip -- alive across
  // the WHOLE position range, which is the property the owner's ruling actually asks for ("a
  // hover-only slip makes the keyboard user scrub blind"). It reads honestly too: at position 0 the
  // reader stands just BEFORE the first transaction, and that transaction is the one an ArrowRight
  // will apply, so the slip already describes what happens next.
  current ??= first;
  current?.setAttribute("data-current", "");

  const notice = document.createElement("p");
  notice.className = "scrub-strip__notice";
  notice.textContent = "Viewing the past — presence paused, threads shown at now.";

  const exit = document.createElement("button");
  exit.type = "button";
  exit.setAttribute("data-scrub-exit", "");
  exit.className = "scrub-strip__exit";
  exit.textContent = "Return to now";
  exit.addEventListener("click", () => handlers.onExit());

  strip.append(rail, slip, notice, exit);
  into.replaceChildren(strip);

  // Restore focus to the tick now marked `data-current` (the one matching the NEW position) --
  // never the one at the OLD index, which no longer exists after the rebuild above. Falls back
  // to nothing only when the rail is EMPTY (a log with no transactions) or the reader was not
  // focused on a tick in the first place (a mouse-driven session gets no unsolicited focus
  // change). Every non-empty rail has a `[data-current]` at every position in [0, ticks.length],
  // including 0 -- see the fallback above, and the range walk in `scrub-strip.test.ts`.
  //
  // `preventScroll: true` for the same reason main.ts's entry focus takes it: the host this rail
  // lives in is pinned to the viewport, so there is nothing to scroll to, yet the default focus
  // behaviour would still scroll the element's BODY-FLOW position (last in the document) into
  // view -- once per arrow press, which is a page that lurches on every keystroke of the
  // scrubber's primary gesture. Focus still fires, so the slip still appears.
  if (hadTickFocus) rail.querySelector<HTMLElement>("[data-current]")?.focus({ preventScroll: true });
};

export type ScrubKeyIntent = { kind: "step"; delta: number } | { kind: "exit" };

/**
 * The keyboard, as a pure table -- the matrix IS the supported set, so an unlisted key is inert by
 * construction rather than by a forgotten branch.
 */
export const scrubKeyIntent = (key: string): ScrubKeyIntent | null => {
  switch (key) {
    case "ArrowLeft": return { kind: "step", delta: -1 };
    case "ArrowRight": return { kind: "step", delta: +1 };
    case "Escape": return { kind: "exit" };
    default: return null;
  }
};
