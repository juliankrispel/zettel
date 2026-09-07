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
  /** The `☰` button's click. `topbar.ts` owns the one `#zoom-nav-toggle` in the page (Task 5) --
   * this is its only wiring; what activating it does belongs to whoever mounts the sidebar. */
  readonly onToggleNav: () => void;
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
  const navToggle = el("button", "zoom-nav-toggle");
  navToggle.id = "zoom-nav-toggle";
  navToggle.type = "button";
  navToggle.textContent = "☰";
  const library = el("a", "zoom-crumb-library");
  library.textContent = "Library";
  const sep = el("span", "zoom-crumb-sep");
  sep.textContent = "›";
  sep.setAttribute("aria-hidden", "true");
  const here = el("span", "zoom-crumb-here");
  here.setAttribute("aria-current", "page");
  crumb.append(navToggle, library, sep, here);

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
  const onNavToggle = (): void => opts.onToggleNav();
  dot.addEventListener("click", onDot);
  library.addEventListener("click", onLibrary);
  navToggle.addEventListener("click", onNavToggle);

  return {
    render: (model) => {
      here.textContent = model.title;
      library.href = model.libraryHref;
      degraded.hidden = !model.degraded;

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
      navToggle.removeEventListener("click", onNavToggle);
      host.replaceChildren();
    },
  };
};
