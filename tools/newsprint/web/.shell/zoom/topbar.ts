// The top bar: where you are, who else is here, and whether anything waits on you.
//
// Numbers from Paper node 1JE-0; the discs' fills and initials from 1JL-0 / 1JN-0, read with
// get_computed_styles. Nothing here prints a connection word except "Degraded", and the
// waiting button names the count and opens the first waiting conversation.

import { agentShaped } from "../../attribution.ts";
import { initialOf } from "../../mention-menu.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import { mountRecordMenu } from "./record-menu.ts";
import { shortcutFor, shortcutTooltip } from "../../shortcuts.ts";

/** Present iff something waits on this seat; the sentence and where activating it goes. */
export interface OwedState {
  readonly count: number;
  readonly first: string | null;
}

export interface TopBarModel {
  readonly title: string;
  /** Everyone the roster reports, this seat included; `self` decides which disc each one gets. */
  readonly present: readonly PresenceSeat[];
  readonly self: string;
  readonly owed: OwedState;
  readonly unread?: number;
  readonly degraded: boolean;
  /**
   * THE SEGMENTS AFTER THE RECORD, ONE PER LEVEL BELOW THE DOCUMENT (spec §2: "the crumb grows by
   * one segment per level and ends in the current node"). Empty at Level 0, `[passage]` at Level 2,
   * `[passage, "archivist, 3h ago"]` at Level 3 -- board 22W-0's `Insulin › Regulation ›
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
  readonly root?: "record" | "staff";
  /** Whether the open record has been put away — the record menu offers the other state. */
  readonly archived?: boolean;
}

/** The waiting button’s accessible name includes its destination. */
export const owedSentence = (count: number): string =>
  `${count} waiting on you · Open the first waiting conversation`;

/** Person, staff or you — the three dresses, one hue (spec §5). */
export const discKindFor = (seat: string, self: string): "you" | "staff" | "person" =>
  seat === self ? "you" : agentShaped(seat) ? "staff" : "person";

export interface TopBar {
  render(model: TopBarModel): void;
  destroy(): void;
}

export interface TopBarOptions {
  readonly host: HTMLElement;
  /** Activating the waiting button zooms to the first thing it counts. */
  readonly openOwed: (thread: string) => void;
  readonly openUpdates?: () => void;
  /** Activating the record segment of the crumb, once a conversation has made it a door (FIX 4b). */
  readonly openDocument: () => void;
  /**
   * Activating one of `model.trail`'s parent segments, by its index in that array. Never called
   * for the last one -- that segment is the current node and is rendered as text, not a control.
   */
  readonly openTrail: (index: number) => void;
  /**
   * Put the open record away, or take it back.
   *
   * OPTIONAL, because the staff page and the tests that predate the menu have no record to act
   * on, and a menu offering to archive nothing is worse than no menu.
   */
  readonly setArchived?: (archived: boolean) => void;
  /** Ask the desktop app to rename this record's folder; `null` in a browser. */
  readonly trash?: (() => void) | null;
  readonly rename?: (() => void) | null;
  readonly people?: () => void;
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
  // THE KEY IS THE CONTROL'S, THE LABEL IS THE PANE'S. `sidebar.ts` owns this button's click, its
  // "Navigation" label and its `aria-expanded` bookkeeping — all of which change as the pane opens
  // and shuts. Its KEY does not change, and naming it here keeps the element's identity with the
  // element's owner: GATE 8 asks whether the control names its key, and the answer must not depend
  // on whether a pane happened to mount.
  navToggle.setAttribute("aria-keyshortcuts", shortcutFor("nav-toggle").ariaKeyShortcuts);
  navToggle.title = shortcutTooltip("nav-toggle", "Navigation");
  const separator = (): HTMLElement => {
    const node = el("span", "zoom-crumb-sep");
    node.textContent = "›";
    node.setAttribute("aria-hidden", "true");
    return node;
  };
  // THE RECORD SEGMENT (FIX 4b): a door only once a conversation is open -- `render()` below is
  // what actually toggles `.hidden`; a hidden button is neither focusable nor clickable by a
  // reader, which is what makes "not a real activatable control" true at Level 0 without this
  // file needing two different element shapes for the two states.
  const record = el("button", "zoom-crumb-record");
  record.type = "button";
  record.hidden = true;
  // AT LEVEL 0 THE RECORD *IS* "HERE". This span names it there and nowhere else; below the
  // document the record is the `record` door and "here" is the last trail segment's own node.
  const titleHere = el("span", "zoom-crumb-here");
  titleHere.setAttribute("aria-current", "page");
  const archivedLabel = el("span", "zoom-record-archived");
  archivedLabel.textContent = "Archived";
  archivedLabel.hidden = true;
  crumb.append(navToggle, record, titleHere, archivedLabel);

  // EACH TRAIL SEGMENT IS ONE NODE FOR AS LONG AS IT IS ON THE CRUMB (0.104.0).
  //
  // This used to be `rebuildTail`: delete everything after `record`, rebuild from `trail`, on every
  // render. That made per-segment motion impossible in both directions -- a segment leaving was
  // already gone before anything could animate it, and a naive "entering" animation would fire on
  // every segment every time, because every segment was always new. It is the passage aperture's
  // lesson at the scale of a breadcrumb: a transition on a rebuilt copy has nothing to track.
  //
  // So segments are RECONCILED by position. One that persists keeps its node -- it does not
  // re-enter -- and only changes role in place (a door when something sits below it, "here" when
  // it is last). A new one at the end enters. One that is gone becomes a REMNANT: its original
  // node, reclassed out of the crumb's vocabulary, inert and aria-hidden, left to animate out and
  // then removed. Logically the crumb is correct the instant `render` returns -- clicks,
  // `aria-current`, and every structural gate see the new trail at once -- and visually the
  // departing segment still gets to leave.
  interface Segment { readonly label: string; readonly wrap: HTMLElement; node: HTMLElement }
  let segments: Segment[] = [];
  let rendered = false;

  const nodeFor = (label: string, index: number, last: boolean): HTMLElement => {
    if (last) {
      const here = el("span", "zoom-crumb-here");
      here.setAttribute("aria-current", "page");
      here.textContent = label;
      return here;
    }
    // A PARENT SEGMENT IS A DOOR, and a door a keyboard can reach -- the same argument
    // `passage-page.ts`'s row makes, and the reason this is a <button> and not a styled span.
    const step = el("button", "zoom-crumb-step");
    step.type = "button";
    step.textContent = label;
    step.addEventListener("click", () => opts.openTrail(index));
    return step;
  };

  const retire = (segment: Segment): void => {
    const { wrap } = segment;
    // OUT OF FLOW, PINNED WHERE IT STOOD. A remnant left in the row still counts toward the row's
    // height -- and a departing step is a <button>, 27.55px against the 24px the row settles at, so
    // for the whole of its exit the top bar stood 3.55px taller. The bar is what the sticky passage
    // slot hangs from, so every aperture moved with it: two e2e scenes caught the pinned document
    // 4px off. A segment leaving must not move anything that is staying.
    const at = wrap.getBoundingClientRect();
    const row = crumb.getBoundingClientRect();
    wrap.style.position = "absolute";
    wrap.style.left = `${at.left - row.left}px`;
    wrap.style.top = `${at.top - row.top}px`;
    // OUT OF THE CRUMB'S VOCABULARY, SO NOTHING MISTAKES IT FOR A SEGMENT: not a separator a
    // count would include, not a step a click could reach, not a "here" a reader would be told
    // they are standing on.
    for (const child of [...wrap.querySelectorAll<HTMLElement>("*"), wrap]) {
      child.classList.remove("zoom-crumb-sep", "zoom-crumb-step", "zoom-crumb-here", "zoom-crumb-seg");
      child.removeAttribute("aria-current");
    }
    wrap.classList.add("zoom-crumb-leaving");
    wrap.setAttribute("aria-hidden", "true");
    wrap.inert = true;
    // `finished` resolves at the end and rejects on cancel, so a remnant is removed either way. A
    // 0ms run (reduced motion) and an environment with no Web Animations both have nothing to
    // wait for, and are removed at once rather than left standing.
    const running = typeof wrap.getAnimations === "function" ? wrap.getAnimations() : [];
    if (running.length === 0) { wrap.remove(); return; }
    void Promise.allSettled(running.map((a) => a.finished)).then(() => wrap.remove());
  };

  const rebuildTail = (title: string, trail: readonly string[], atStaff: boolean): void => {
    titleHere.textContent = title;
    // HIDING IT IS NOT ENOUGH. Below the document the title lives in the `record` door, and a
    // hidden span that still says `zoom-crumb-here` and `aria-current="page"` is a second claim to
    // be the current page -- the first one in document order, so every `.zoom-crumb-here` query
    // found the record's title instead of the segment the reader is actually on.
    const atDocument = trail.length === 0;
    titleHere.hidden = !atDocument;
    titleHere.classList.toggle("zoom-crumb-here", atDocument);
    if (atDocument) titleHere.setAttribute("aria-current", "page");
    else titleHere.removeAttribute("aria-current");
    const next: Segment[] = [];
    const count = Math.max(segments.length, trail.length);
    for (let index = 0; index < count; index += 1) {
      const was = segments[index];
      const label = trail[index];
      const last = index === trail.length - 1;
      if (label === undefined) { if (was !== undefined) retire(was); continue; }
      if (was !== undefined && was.label === label) {
        // SAME SEGMENT, POSSIBLY A NEW ROLE. The wrapper and its separator keep their identity, so
        // nothing about this segment animates; only its inner node is swapped when it moves
        // between being a door and being "here".
        const wantsHere = last;
        const isHere = was.node.classList.contains("zoom-crumb-here");
        if (wantsHere !== isHere) {
          const node = nodeFor(label, index, last);
          was.node.replaceWith(node);
          was.node = node;
        }
        was.wrap.querySelector<HTMLElement>(".zoom-crumb-sep")!.hidden = atStaff && index === 0;
        next.push(was);
        continue;
      }
      if (was !== undefined) retire(was);
      const wrap = el("span", "zoom-crumb-seg");
      const node = nodeFor(label, index, last);
      const sep = separator();
      sep.hidden = atStaff && index === 0;
      wrap.append(sep, node);
      // THE FIRST RENDER NEVER ANIMATES. A page opened straight onto `#t/...` has a three-segment
      // crumb from the start, and fanning all three in would be a cascade announcing a journey
      // the reader never took -- the same exclusion a conversation's turns have on first paint.
      if (rendered) wrap.dataset["entering"] = "";
      // In position order, ahead of any remnant still leaving at the tail.
      const anchor = next[next.length - 1]?.wrap ?? titleHere;
      anchor.after(wrap);
      // CLEARED ONCE IT HAS ARRIVED -- and only AFTER the insertion above. An element outside the
      // document has no computed style and so no animations, and the first version of this asked
      // before inserting: it found nothing running, cleared `data-entering` at once, and the enter
      // animation this whole reconciler exists for would never have played in a browser. Left
      // behind, the attribute described a segment that entered long ago, including on the remnant a
      // later climb made of it. With nothing running (reduced motion, or no Web Animations) it is
      // cleared a microtask later, so `render()` still returns with the new segment marked.
      if (wrap.dataset["entering"] !== undefined) {
        const settle = (): void => { delete wrap.dataset["entering"]; };
        const running = typeof wrap.getAnimations === "function" ? wrap.getAnimations() : [];
        if (running.length === 0) queueMicrotask(settle);
        else void Promise.allSettled(running.map((a) => a.finished)).then(settle);
      }
      next.push({ label, wrap, node });
    }
    segments = next;
    rendered = true;
  };

  const right = el("div", "zoom-bar-right");
  const degraded = el("span", "zoom-degraded");
  degraded.hidden = true;
  degraded.textContent = "Degraded";
  const dot = el("button", "zoom-state-dot");
  dot.type = "button";
  dot.hidden = true;
  const waitingLabel = el("span");
  const waitingArrow = el("span");
  waitingArrow.textContent = "→";
  waitingArrow.setAttribute("aria-hidden", "true");
  dot.append(waitingLabel, waitingArrow);
  const discs = el("button", "zoom-bar-right zoom-people-trigger");
  discs.type = "button";
  discs.setAttribute("aria-label", "People on this document");
  discs.setAttribute("aria-haspopup", "dialog");
  discs.setAttribute("aria-expanded", "false");
  discs.addEventListener("click", () => opts.people?.());

  // THE RECORD'S OWN ACTS, at the right of the bar rather than on every row of the sidebar.
  // Mounted before the discs so the presence discs stay the rightmost thing, which is where the
  // eye already looks for them.
  const menu = opts.setArchived === undefined ? null : mountRecordMenu({
    host: right, setArchived: opts.setArchived, rename: opts.rename ?? null, trash: opts.trash, people: opts.people, win: doc.defaultView ?? window,
  });
  right.append(degraded, dot, discs);
  host.replaceChildren(crumb, right);

  let owedTarget: string | null = null;
  const onDot = (): void => { if (opts.openUpdates) opts.openUpdates(); else if (owedTarget !== null) opts.openOwed(owedTarget); };
  const onRecord = (): void => opts.openDocument();
  dot.addEventListener("click", onDot);
  record.addEventListener("click", onRecord);

  return {
    render: (model) => {
      degraded.hidden = !model.degraded;
      archivedLabel.hidden = model.archived !== true || model.root === "staff";

      // The record segment is a door exactly when there is something below it, which is what
      // `trail` being non-empty means. A hidden button is neither focusable nor clickable, so
      // "not a real activatable control at Level 0" needs no second element shape.
      record.hidden = model.root === "staff" || model.trail.length === 0;
      // The seat-title pattern (`disc.title = author` a few lines below) doesn't apply here --
      // this segment's own text IS the full record name already; a long PASSAGE is what needs
      // truncating, and `.zoom-crumb-here`'s CSS (zoom.css) does that with an ellipsis rather
      // than this file cutting the string, so the right-side discs never get pushed off.
      record.textContent = model.title;
      // AWAY FROM A RECORD THERE IS NOTHING TO PUT AWAY. The staff page is the top bar's other
      // root, and it is not a record.
      menu?.render({ archived: model.archived === true, hidden: model.root === "staff" });
      rebuildTail(model.title, model.trail, model.root === "staff");

      // The updates door remains available when caught up; legacy callers retain the owed count.
      owedTarget = model.owed.first;
      dot.hidden = model.root === "staff" || (model.unread === undefined && model.owed.count === 0);
      waitingLabel.textContent = model.unread === undefined ? `${model.owed.count} waiting on you` : model.unread ? `${model.unread} update${model.unread === 1 ? "" : "s"} for you` : "Updates";
      if (model.owed.count > 0 || model.unread !== undefined) {
        const sentence = model.unread === undefined ? owedSentence(model.owed.count) : `${model.unread} unread responses · Review updates for you`;
        dot.setAttribute("aria-label", sentence);
        dot.title = sentence;
      }

      discs.replaceChildren(...model.present.map((seat) => {
        const kind = discKindFor(seat.agent, model.self);
        const disc = el("span", `zoom-disc zoom-disc-${kind}`);
        disc.textContent = initialOf(seat.agent);
        // The seat is the disc's second level -- the initial alone names nobody.
        const status = seat.workingThread !== undefined ? "answering" : seat.status;
        const label = `${seat.agent}${status === undefined ? "" : ` · ${status}`}`;
        disc.title = label;
        disc.setAttribute("aria-label", kind === "you" ? `You, ${label}` : label);
        if (status !== undefined) {
          const word = el("span", "zoom-presence-status");
          word.textContent = status;
          const group = el("span", "zoom-presence-seat");
          group.append(disc, word);
          return group;
        }
        return disc;
      }));
      discs.hidden = opts.people === undefined || model.root === "staff";
      if (discs.childElementCount === 0) discs.textContent = "People";
    },
    destroy: () => {
      menu?.destroy();
      dot.removeEventListener("click", onDot);
      record.removeEventListener("click", onRecord);
      // `host.replaceChildren()` clears `navToggle` out of the DOM too -- mount.ts's own destroy
      // order (sidebar first, then this) is load-bearing precisely because of this line; see the
      // comment there.
      host.replaceChildren();
    },
  };
};
