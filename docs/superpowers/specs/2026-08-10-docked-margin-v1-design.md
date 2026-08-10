# Docked Margin v1 — implementation spec

- **Status:** Ready for implementation. The behavior is settled in `docs/margin.zettel`; the
  numeric values below are the first concrete values to verify visually.
- **Branch:** `codex/docked-margin-v1`
- **Source decisions:** `docs/margin.zettel`, “Thread layout target” and “Typography
  acceptance”; discussion threads `3614.anVsaWFuLWtyaXNwZWw` and
  `9176.YWdlbnQvbWFyZ2luLWJyYWluc3Rvcm0`.
- **Scope:** Newsprint's thread pane only. No record, Reading API, or collaboration protocol
  changes.

## Question this slice answers

Can a reader open the Margin and continue reading or editing the passage it discusses, while the
thread itself reads as a conversation rather than a column of undifferentiated small text?

The current answer is no. The pane is visually modal despite being implemented as non-modal: it
slides over the document, a scrim intercepts the document's pointer input, and a remembered width
may consume 92% of the viewport. Replies then fill whatever width remains, while their muted
bylines do too little to separate one voice from the next.

## Responsive layout contract

### Wide viewports: a dock

At `72rem` and wider (nominally 1152px), an open Margin is a fixed column at the right edge below
the masthead. The page reserves exactly the pane's effective width, so the document is laid out in
the remaining space. It is not translated under an overlay.

The rail remains readable in that remaining space. While the dock is open it uses its existing
compact, left-gutter treatment rather than competing with the pane for the right gutter. After the
new page width has taken effect, anchor rectangles are measured again and rail cards are placed
from the new geometry. Closing performs the same reflow in reverse.

There is no scrim. The editor remains visible and interactive beside the pane. The fixed masthead
continues to span the viewport and remains above the pane.

### Smaller viewports: an overlay

Below `72rem`, opening the Margin does not reserve document width. The pane remains a right-edge
overlay with its bounded desktop width. At the existing handset breakpoint (`759px` and below) it
becomes full width and its resize handle is hidden.

No scrim is rendered at any width. On a handset the pane itself covers the viewport; on a medium
viewport the uncovered document remains a live, non-modal surface.

### Width

One shared CSS value controls both the pane and the wide-layout reservation:

- default: `22rem`
- minimum: `20rem`
- maximum: `24rem`
- handset: `100vw`

Drag resizing remains. `newsprint:pane-width` remains reader-local, but legacy, corrupt, and newly
dragged values are clamped to the same `20rem`–`24rem` range before application. The viewport is an
additional hard bound. A saved value can never recreate the former 92%-wide pane.

The effective width custom property belongs on the page/body, not only on `#pane`: the page and
pane must consume the same value or a gap/overlap is inevitable.

## Focus and semantics

The Margin is a labelled complementary reading surface, not a modal dialog.

- Remove `role="dialog"`, `aria-modal`, and the scrim from the markup and shell.
- Opening does not move focus into the pane. Whatever owned focus before `setOpen(true)` keeps it.
- Escape still requests close when no nested control has consumed Escape.
- If focus is inside the pane when it closes, restore the latest live rail opener (or the editor
  fallback already supplied by `main.ts`). If focus is outside the pane, leave it alone.
- Opening, resizing, and closing do not rebuild the editor or alter its model selection.
- The same preservation applies to both editors nested in the Margin. A non-empty composer draft
  and an open in-turn reply edit keep their mounted node identity, draft text, and caret through a
  drag and through both directions of the `72rem` dock/overlay transition.

This makes the interaction match the layout: two simultaneously live reading surfaces, with an
explicit Close control for readers who enter the pane.

## Conversation typography

The thread uses the document's inherited typographic family at a smaller scale. The conversation
column — header, replies, and composer — is capped at `42ch` and centered within the pane. Lists,
quotes, and code remain inside that measure; code may scroll horizontally rather than widening the
pane.

Attribution supplies the turn structure without relying on avatars or color:

- each live reply keeps one structurally separate byline before its body;
- the byline gains enough weight, size, spacing, and contrast to be the first scannable element of
  a turn;
- turns retain a quiet rule/vertical gap, so removing color still leaves distinct voices;
- reply prose retains the document family, comfortable leading, and the smaller Margin scale.

Agent italics are deliberately excluded. The record does not yet expose the settled declared
`human | agent` seat kind, and name-shape guessing is forbidden. V1 gives all bylines the same
honest hierarchy; the identity slice will add structural italics later.

## Reflow seam

Rail placement is derived from rendered document rectangles. Changing available document width
therefore invalidates placement even when the record itself did not change.

`mountConversation` will expose its existing single `paint()` through a registered layout-refresh
callback. `main.ts` schedules that callback for the next animation frame after the pane shell:

- opens or closes;
- changes its effective drag width while docked; or
- crosses a responsive boundary on window resize.

The scheduling is coalesced: a drag may produce many pointer moves but owes at most one paint per
frame. This is a presentation repaint only. It does not dispatch an editor transaction, replace
the editor, or create a second document-change subscription.

`renderPane` continues to own thread content. `pane-shell` becomes the sole owner of open/closed
chrome classes and page layout state, removing the current duplicate ownership.

## Acceptance

1. At 1440×1000, opening a thread places the pane beside the page. Pane, document, and compact rail
   rectangles do not overlap; no scrim exists; the editor accepts input while the thread stays
   open.
2. Opening and closing do not force focus away from an outside control/editor. Closing from inside
   the pane restores the current rail opener. Escape remains available and nested Escape wins.
3. A drag and a legacy oversized saved width cannot move the effective pane outside 20–24rem, and
   the page reservation always equals the pane's rendered width.
4. A thread anchored in wrapping prose is remeasured after open, resize, and close; its rail card
   remains aligned to the post-reflow anchor rather than the old geometry.
5. At 390×844, the Margin is a full-width overlay, the body has no dock reservation, and the resize
   handle is absent.
6. Reply content never exceeds the 42ch conversation measure. Long code scrolls inside it.
7. A grayscale screenshot with at least three turns by two seats reads as a conversation without
   avatars or color; a wide screenshot shows the document readable beside the pane.
8. With an in-turn reply edit open and a non-empty composer draft, drag resizing and crossing the
   dock/overlay breakpoint in both directions preserve both editor hosts, their text, and their
   carets. This extends the existing mid-edit/mid-compose preservation gate to the new repaint
   source.
9. Selecting composer text while docked places the floating toolbar within tolerance of the real
   selection rectangle. After a pane drag it either tracks the new rectangle or deliberately
   dismisses; it never remains stranded at the old coordinates.
10. Width clamping is proven at 16px and at a non-16px root size. The effective pixel range follows
    the live root `font-size`, not an assumed conversion.

## Out of scope

- declared human/agent seat identity and agent italics;
- reply history, edited labels, and claimed times;
- thread synopses, quote-truth UI, images, and working-agent presence;
- changes to rail content, thread lifecycle, reply editing, reactions, or the Reading API;
- a new pane mode, route, or mobile navigation model.

## Harvest

Implementation is not complete until its settled result is written back into the body of
`docs/margin.zettel` through the Zettel CLI: dock, bounded measure, and attribution hierarchy
landed in this slice; agent italics remain open until declared seat identity exists. The record
note names the implementation commit so a later Margin session can distinguish shipped behavior
from an unimplemented proposal without reopening the two source threads.
