// The top bar: where you are, who else is here, and whether anything waits on you.
//
// Numbers from Paper node 1JE-0; the discs' fills and initials from 1JL-0 / 1JN-0, read with
// get_computed_styles. Nothing here prints a connection word except "Degraded", and the state
// dot's sentence is its accessible name and title, never its text (spec §3).

import { agentShaped } from "../../attribution.ts";
import { initialOf } from "../../mention-menu.ts";
import type { PresenceSeat } from "../../record-tools.tsx";

/** Present iff something waits on this seat; the sentence and where activating it goes. */
export interface OwedState {
  readonly count: number;
  readonly first: string | null;
}

export interface TopBarModel {
  readonly title: string;
  readonly libraryHref: string;
  /** Everyone the roster reports, this seat included; `self` decides which disc each one gets. */
  readonly present: readonly PresenceSeat[];
  readonly self: string;
  readonly owed: OwedState;
  readonly degraded: boolean;
  /**
   * THE SEGMENTS AFTER THE RECORD, ONE PER LEVEL BELOW THE DOCUMENT (spec §2: "the crumb grows by
   * one segment per level and ends in the current node"). Empty at Level 0, `[passage]` at Level 2,
   * `[passage, "archivist, 3h ago"]` at Level 3 -- board 22W-0's `Library › Insulin › Regulation ›
   * you, Sep 2 › archivist, 10:15`.
   *
   * WAS `conversation: { label } | null` (FIX 4b, 2026-09-08), which could say "one level deeper
   * than the record" and nothing else. Level 3 is two levels deeper, and a crumb that dropped the
   * passage to make room would have said the branch was a child of the record.
   *
   * Every segment but the last is a door -- board 1PH-0's rule, unchanged: the parent segments
   * activate, the current one does not.
   */
  readonly trail: readonly string[];
}

/**
 * The dot's accessible name. Printed nowhere: 1JE-0 draws a dot, and the sentence is what a
 * screen reader and a tooltip say about it.
 */
export const owedSentence = (count: number): string =>
  `${count} waiting on you`;

/** Person, staff or you — the three dresses, one hue (spec §5). */
export const discKindFor = (seat: string, self: string): "you" | "staff" | "person" =>
  seat === self ? "you" : agentShaped(seat) ? "staff" : "person";

export interface TopBar {
  render(model: TopBarModel): void;
  destroy(): void;
}

export interface TopBarOptions {
  readonly host: HTMLElement;
  /** Activating the state dot zooms to the first thing it counts. */
  readonly openOwed: (thread: string) => void;
  readonly followLibrary: (event: MouseEvent) => void;
  /** Activating the record segment of the crumb, once a conversation has made it a door (FIX 4b). */
  readonly openDocument: () => void;
  /**
   * Activating one of `model.trail`'s parent segments, by its index in that array. Never called
   * for the last one -- that segment is the current node and is rendered as text, not a control.
   */
  readonly openTrail: (index: number) => void;
}

export const mountTopBar = (opts: TopBarOptions): TopBar => {
  const { host } = opts;
  const doc = host.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) => {
    const node = doc.createElement(tag);
    if (className !== undefined) node.className = className;
    return node;
  };

  const crumb = el("nav", "zoom-crumb");
  // `topbar.ts` OWNS THE ELEMENT, NOT THE CLICK. `#zoom-nav-toggle` is created here (the crumb's
  // first child) because the sidebar needs a real node to bind its own listener to before it can
  // mount (mount.ts constructs the top bar first for exactly that reason) -- but the click itself,
  // its label, and its `aria-expanded` bookkeeping all belong to `sidebar.ts`, which attaches its
  // own listener to this exact button. A second listener here (there used to be one, wired to a
  // no-op) bought nothing and cost a round of review to notice it was disarmed.
  const navToggle = el("button", "zoom-nav-toggle");
  navToggle.id = "zoom-nav-toggle";
  navToggle.type = "button";
  navToggle.textContent = "☰";
  const library = el("a", "zoom-crumb-library");
  library.textContent = "Library";
  const separator = (): HTMLElement => {
    const node = el("span", "zoom-crumb-sep");
    node.textContent = "›";
    node.setAttribute("aria-hidden", "true");
    return node;
  };
  const sep = separator();
  // THE RECORD SEGMENT (FIX 4b): a door only once a conversation is open -- `render()` below is
  // what actually toggles `.hidden`; a hidden button is neither focusable nor clickable by a
  // reader, which is what makes "not a real activatable control" true at Level 0 without this
  // file needing two different element shapes for the two states.
  const record = el("button", "zoom-crumb-record");
  record.type = "button";
  record.hidden = true;
  const here = el("span", "zoom-crumb-here");
  here.setAttribute("aria-current", "page");
  crumb.append(navToggle, library, sep, record, here);
  // EVERYTHING AFTER `record` IS REBUILT PER RENDER, and everything before it is not. The crumb's
  // depth is now data (`model.trail`), so the separators and the intermediate segments cannot be
  // static elements toggled by `hidden` -- but `#zoom-nav-toggle` sits at the head of this same
  // element and belongs to `sidebar.ts`, which binds a listener to that exact node at mount. So
  // the rebuild starts strictly after `record`, and the four fixed children keep their identity
  // for the life of the bar.
  const rebuildTail = (title: string, trail: readonly string[]): void => {
    while (record.nextSibling !== null) crumb.removeChild(record.nextSibling);
    // AT LEVEL 0 THE RECORD *IS* "HERE", so it is the `here` span that names it and the hidden
    // `record` button that says nothing -- and the one fixed separator already between `library`
    // and `record` is the only one the crumb needs. Every deeper level adds a separator PER
    // SEGMENT, which is what "grows by one segment per level" costs in punctuation.
    if (trail.length === 0) {
      here.textContent = title;
      crumb.append(here);
      return;
    }
    trail.forEach((label, index) => {
      crumb.append(separator());
      if (index === trail.length - 1) {
        here.textContent = label;
        crumb.append(here);
        return;
      }
      // A PARENT SEGMENT IS A DOOR, and a door a keyboard can reach -- the same argument
      // `passage-page.ts`'s row makes, and the reason this is a <button> and not a styled span.
      const step = el("button", "zoom-crumb-step");
      step.type = "button";
      step.textContent = label;
      step.addEventListener("click", () => opts.openTrail(index));
      crumb.append(step);
    });
  };

  const right = el("div", "zoom-bar-right");
  const degraded = el("span", "zoom-degraded");
  degraded.hidden = true;
  degraded.textContent = "Degraded";
  const dot = el("button", "zoom-state-dot");
  dot.type = "button";
  dot.hidden = true;
  const discs = el("div", "zoom-bar-right");

  right.append(degraded, dot, discs);
  host.replaceChildren(crumb, right);

  let owedTarget: string | null = null;
  const onDot = (): void => { if (owedTarget !== null) opts.openOwed(owedTarget); };
  const onLibrary = (event: MouseEvent): void => opts.followLibrary(event);
  const onRecord = (): void => opts.openDocument();
  dot.addEventListener("click", onDot);
  library.addEventListener("click", onLibrary);
  record.addEventListener("click", onRecord);

  return {
    render: (model) => {
      library.href = model.libraryHref;
      degraded.hidden = !model.degraded;

      // The record segment is a door exactly when there is something below it, which is what
      // `trail` being non-empty means. A hidden button is neither focusable nor clickable, so
      // "not a real activatable control at Level 0" needs no second element shape.
      record.hidden = model.trail.length === 0;
      // The seat-title pattern (`disc.title = author` a few lines below) doesn't apply here --
      // this segment's own text IS the full record name already; a long PASSAGE is what needs
      // truncating, and `.zoom-crumb-here`'s CSS (zoom.css) does that with an ellipsis rather
      // than this file cutting the string, so the right-side discs never get pushed off.
      record.textContent = model.title;
      rebuildTail(model.title, model.trail);

      // ABSENT, NOT DIMMED. Spec §3: the dot is identity when a turn names you and absent
      // otherwise -- there is no resting grey dot to read as "nothing waits on you", because a
      // page with nothing owed should say nothing at all.
      owedTarget = model.owed.first;
      dot.hidden = model.owed.count === 0;
      if (model.owed.count > 0) {
        const sentence = owedSentence(model.owed.count);
        dot.setAttribute("aria-label", sentence);
        dot.title = sentence;
      }

      discs.replaceChildren(...model.present.map((seat) => {
        const kind = discKindFor(seat.agent, model.self);
        const disc = el("span", `zoom-disc zoom-disc-${kind}`);
        disc.textContent = initialOf(seat.agent);
        // The seat is the disc's second level -- the initial alone names nobody.
        disc.title = seat.agent;
        disc.setAttribute("aria-label", kind === "you" ? `You, ${seat.agent}` : seat.agent);
        return disc;
      }));
    },
    destroy: () => {
      dot.removeEventListener("click", onDot);
      library.removeEventListener("click", onLibrary);
      record.removeEventListener("click", onRecord);
      // `host.replaceChildren()` clears `navToggle` out of the DOM too -- mount.ts's own destroy
      // order (sidebar first, then this) is load-bearing precisely because of this line; see the
      // comment there.
      host.replaceChildren();
    },
  };
};
