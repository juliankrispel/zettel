// tools/newsprint/web/.shell/zoom/row-detail.ts
//
// WHAT A MARKED ROW SAYS WHEN YOU REACH IT -- in a float, not in the row.
//
// The sentence and the row's two acts used to appear inside the row on hover. On screen that grew
// the row by a line and pushed every row beneath it down as the pointer travelled: a list of
// records that moves under the hand reading it (owner, 2026-09-22). A float costs no layout, which
// is the same reason the discs popover floats -- "a glance, not a place" (task-board row 159).
//
// FIXED, NOT ABSOLUTE. `#zoom-sidebar` scrolls (`overflow-y: auto`), and a scroll container clips
// on both axes -- an absolutely positioned child would be cut off at the sidebar's edge rather
// than sitting beside it. So this is positioned from the row's own rect, in the viewport.
//
// THE ROW KEEPS ITS SENTENCE. `.zoom-doc-said` stays in the row as its `aria-describedby` target,
// visually hidden: a screen reader hears the row and its description together, whether or not a
// pointer ever arrives. This float is the EYE's version of that sentence, never its only carrier.

import { createHoverHandoff, type HoverHandoffOptions } from "../../popover-hover.ts";

export interface RowDetailActs {
  readonly onShowChanges: (name: string) => void;
  readonly onDismiss: (name: string) => void;
}

export interface RowDetail {
  destroy(): void;
}

export const mountRowDetail = (
  host: HTMLElement,
  acts: RowDetailActs,
  hoverOpts: HoverHandoffOptions = {},
): RowDetail => {
  const page = host.ownerDocument;
  const win = page.defaultView!;
  // THE PAUSE AND THE GRACE COME FROM ONE PLACE (`popover-hover.ts`), so this float behaves like
  // every other one: it waits before speaking, and it waits before going, which is what makes its
  // buttons reachable at all.
  const hover = createHoverHandoff({ win, ...hoverOpts });
  const float = page.createElement("div");
  float.className = "zoom-row-detail";
  float.hidden = true;
  const said = page.createElement("span");
  said.className = "zoom-row-detail-said";
  const show = page.createElement("button");
  show.type = "button";
  show.className = "zoom-doc-show-changes";
  show.textContent = "Show changes →";
  const dismiss = page.createElement("button");
  dismiss.type = "button";
  dismiss.className = "zoom-doc-dismiss";
  dismiss.textContent = "Dismiss";
  float.append(said, show, dismiss);
  page.body.append(float);

  let subject: HTMLElement | null = null;

  const conceal = (): void => {
    float.hidden = true;
    subject = null;
  };
  const hide = (): void => hover.settle(conceal);

  const place = (row: HTMLElement): void => {
    const rect = row.getBoundingClientRect();
    const name = row.dataset["record"];
    const mark = row.dataset["mark"];
    if (name === undefined || mark === undefined) return hide();
    subject = row;
    said.textContent = row.querySelector(".zoom-doc-said")?.textContent ?? "";
    // Only a CHANGED record has passages to walk; a new one has only ever been listed.
    show.hidden = mark !== "changed";
    show.setAttribute("aria-label", `Show changes in ${row.textContent?.trim() ?? name}`);
    dismiss.setAttribute("aria-label", mark === "new"
      ? `Dismiss ${name}, a record new to this device`
      : `Dismiss changes in ${name}`);
    float.hidden = false;
    // Beside the row, nudged up so the float's first line sits on the row's own baseline. Kept
    // inside the viewport, because a shelf row near the bottom would otherwise speak off-screen.
    const top = Math.min(rect.top, win.innerHeight - float.offsetHeight - 8);
    float.style.top = `${Math.max(8, top)}px`;
    float.style.left = `${rect.right + 8}px`;
  };

  const enter = (event: Event): void => {
    const row = (event.target as Element | null)?.closest<HTMLElement>(".zoom-doc-row[data-mark]");
    if (!row) return;
    // Keyboard focus is deliberate and speaks at once; a pointer waits the shared pause.
    hover.point(() => place(row), { now: event.type === "focusin" });
  };

  const leave = (event: Event): void => {
    const next = (event as MouseEvent).relatedTarget ?? (event as FocusEvent).relatedTarget;
    // Moving INTO the float keeps it: its buttons are the point of it.
    if (next instanceof Node && (float.contains(next) || subject?.contains(next))) return hover.hold();
    // Otherwise the float waits out the grace, which is the time the pointer needs to reach it
    // across the gap between the shelf and the float.
    hover.release(conceal);
  };

  const onKey = (event: KeyboardEvent): void => { if (event.key === "Escape") hide(); };

  host.addEventListener("mouseover", enter);
  host.addEventListener("focusin", enter);
  host.addEventListener("mouseout", leave);
  host.addEventListener("focusout", leave);
  float.addEventListener("mouseenter", () => hover.hold());
  float.addEventListener("mouseleave", () => hover.release(conceal));
  page.addEventListener("keydown", onKey);
  // A float placed from a rect is wrong the moment anything moves.
  host.addEventListener("scroll", hide, true);
  win.addEventListener("resize", hide);

  show.addEventListener("click", () => {
    const name = subject?.dataset["record"];
    hide();
    if (name !== undefined) acts.onShowChanges(name);
  });
  dismiss.addEventListener("click", () => {
    const name = subject?.dataset["record"];
    hide();
    if (name !== undefined) acts.onDismiss(name);
  });

  return {
    destroy: () => {
      hide();
      host.removeEventListener("mouseover", enter);
      host.removeEventListener("focusin", enter);
      host.removeEventListener("mouseout", leave);
      host.removeEventListener("focusout", leave);
      host.removeEventListener("scroll", hide, true);
      win.removeEventListener("resize", hide);
      page.removeEventListener("keydown", onKey);
      hover.destroy();
      float.remove();
    },
  };
};
