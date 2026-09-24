// The top bar: where you are, who else is here, and whether anything waits on you.
//
// Numbers from Paper node 1JE-0; the discs' fills and initials from 1JL-0 / 1JN-0, read with
// get_computed_styles. Nothing here prints a connection word except "Degraded", and the
// waiting button names the count and opens the first waiting conversation. Its accessible
// sentence may carry a cross-record clause (change awareness, slice 3); that clause is never
// printed, and the printed label is unchanged by it.

import { agentShaped } from "../../attribution.ts";
import { paintSeatInitial } from "../../seat-avatars.ts";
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
  /** Other records whose shelf projection is changed; absence makes no cross-record claim. */
  readonly changedRecords?: number;
  readonly degraded: boolean;
  /**
   * Breadcrumb segments after the record, one per zoom level. Empty at the document;
   * [passage] at Level 2; [passage, turn] at Level 3. Only parent segments are buttons.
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
  readonly hasUnsentReply?: () => boolean;
  readonly showUnsentReply?: () => void;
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
  // Create the toggle before mountSidebar binds its click, label and expanded state.
  // The sidebar is the only owner of that interaction.
  const navToggle = el("button", "zoom-nav-toggle");
  navToggle.id = "zoom-nav-toggle";
  navToggle.type = "button";
  navToggle.textContent = "☰";
  // The shortcut is fixed; sidebar.ts owns the changing label and expanded state.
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

  // Reuse breadcrumb nodes by position so unchanged segments do not animate on repaint.
  // Departing segments become inert, aria-hidden remnants until their exit animation ends.
  // The accessible trail updates immediately; only its old paint lingers.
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
    // Pin departing segments outside the flow: their exit must not change the bar's height
    // or move the sticky passage below it.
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
    // Below the document, only the final trail segment is current. Remove this hidden
    // title's class and aria-current too, so selectors cannot mistake it for that segment.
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
      // Read animations after insertion; detached nodes have none. Clear data-entering on
      // finish or cancel so a later label update cannot replay the entrance.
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
    host: right, setArchived: opts.setArchived, rename: opts.rename ?? null, trash: opts.trash, people: opts.people,
    hasUnsentReply: opts.hasUnsentReply, showUnsentReply: opts.showUnsentReply, win: doc.defaultView ?? window,
  });
  right.append(degraded, dot, discs);
  host.replaceChildren(crumb, right);

  let owedTarget: string | null = null;
  // THE DOOR GOES WHERE THE WORDS POINT. The label is chosen by the same precedence below
  // (waiting first, then updates), so a dot reading "1 waiting on you" must open that
  // conversation rather than the review queue it would have opened when updates always won.
  let dotOpensOwed = false;
  const onDot = (): void => {
    if (dotOpensOwed && owedTarget !== null) return opts.openOwed(owedTarget);
    if (opts.openUpdates) return opts.openUpdates();
    if (owedTarget !== null) opts.openOwed(owedTarget);
  };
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

      // TWO KINDS OF STATE, ONE CONTROL, AND AN OBLIGATION OUTRANKS NEWS. `owed` is someone
      // blocked on you; `unread` is someone answering you. The shelf already ranks them that way
      // -- its WAITING ON YOU band sits above the records that merely changed -- so this cannot
      // invert the order two panes away.
      //
      // The owed branch used to be reachable only when `unread` was absent, and `mount.ts` always
      // passes `review.count()`, a number. So in the running app it was DEAD: a record with three
      // conversations waiting on you printed "Caught up", with the door disabled, while the shelf
      // said the opposite (owner, on screen, 2026-09-23).
      owedTarget = model.owed.first;
      const waiting = model.owed.count > 0;
      dotOpensOwed = waiting;
      const updates = (model.unread ?? 0) > 0;
      // SILENCE, NOT REASSURANCE. "Caught up" was a claim scoped to this record, sitting next to a
      // shelf that might be showing five changed records -- and a disabled button making it. When
      // there is no state, there is no dot: spec §2/§3, one state dot whose sentence is never
      // printed.
      dot.hidden = model.root === "staff" || (!waiting && !updates);
      // A VISIBLE DOT ALWAYS HAS SOMEWHERE TO GO -- which is the same condition as being visible,
      // so the two states are one expression. Disabled as well as hidden, because `hidden` stops a
      // reader reaching it but not a script, and a control with nowhere to go must do nothing by
      // both routes.
      dot.disabled = dot.hidden;
      waitingLabel.textContent = waiting
        ? `${model.owed.count} waiting on you`
        : `${model.unread ?? 0} update${model.unread === 1 ? "" : "s"} for you`;
      if (waiting || updates) {
        let sentence = waiting ? owedSentence(model.owed.count) : `${model.unread} unread responses · Review updates for you`;
        // THE CLAUSE STATES, IT NEVER NAVIGATES, AND IT IS NEVER PRINTED. Activating the dot still
        // goes to the first thing it counts, which is this record's news -- other records are one
        // keystroke away in the shelf, which shows them per row. A positive count earns the claim:
        // an unreadable ledger yields `undefined` here, never 0, because "0 records changed" is a
        // statement about other people's work that nobody checked.
        if (model.changedRecords) sentence += ` · ${model.changedRecords} record${model.changedRecords === 1 ? "" : "s"} changed`;
        dot.setAttribute("aria-label", sentence);
        dot.title = sentence;
      }

      discs.replaceChildren(...model.present.map((seat) => {
        const kind = discKindFor(seat.agent, model.self);
        const disc = el("span", `zoom-disc zoom-disc-${kind}`);
        paintSeatInitial(disc, seat.agent);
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
