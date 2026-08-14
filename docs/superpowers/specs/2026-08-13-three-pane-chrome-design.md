# The three-pane chrome

**Date:** 2026-08-13
**Status:** accepted (owner's design call, this session)
**Scope:** `tools/newsprint`. No model changes, no record bytes, no CLI surface.
**Supersedes:** the "One dock, two occupants" section of
`docs/superpowers/specs/2026-08-13-changes-pane-design.md` — generalised, not reversed. Amendments
1 and 2 to that spec stand and should land in the same pass.

## The law

**A newsprint window is three panes and nothing else.**

| Pane | Owner | Collapsed state |
|---|---|---|
| Left | the contents outline | the existing compact miniature — one rule per heading |
| Main | the document | never collapses |
| Right | one surface at a time, from a fixed set of three | absent |

Anything that is not one of those three is furniture, and this slice removes it. The window
currently also carries a right-gutter thread rail, floating comment markers over the prose, an
attention popover hanging from the masthead, and a keyboard-help popover — four surfaces competing
with three panes for the same screen.

## The right pane is a stack with three roots

This is the structural idea the rest follows from. The right pane is not three panels that each
invent their own navigation; it is **one navigation stack** whose sticky header is
`[back] Title [close]`, with three possible roots:

- **Changes** — the act ledger (the changes-pane spec, as amended)
- **Comments** — every thread in the document
- **Notifications** — what is owed to you, and who is present

Pushing onto the stack is how you go deeper, and it is the same gesture everywhere: a comment in
the Comments list pushes that thread; a block clicked in the document pushes the Changes list
scoped to that block. `back` pops. `close` dismisses the pane entirely. One header, one stack, one
mental model — and the Comments-list-into-a-thread behaviour the owner asked for is then not a
special case but the general one.

**Only one root is open at a time**, selected by its masthead button, which toggles. The Changes
root's title and close control move into that sticky header rather than being drawn inside the
pane's body.

### Notifications joins the pane

The attention popover retires and its content becomes the Notifications root. This is consistent
with the split already ruled: the bell keeps *what is owed to you* — mentions of your seat, here
and elsewhere — plus roster presence; the activity half stays in Changes, which shows the ink
rather than a count.

### Comments joins the pane, and the rail retires

The Comments root is the right-gutter rail relocated, not a new surface. That is worth stating
plainly because it turns an addition into a subtraction: the rail's job — see every thread, jump to
one — is exactly the Comments list. Under a three-pane law a fourth column cannot survive.

The Comments root has two tabs: **open** and **resolved**. Tabs are justified here in a way they
were not in the Changes pane: these are two disjoint sets with different lifecycles, not two sort
orders over one set, and the resolved set is the archive you visit deliberately.

**The Comments button appears only when the document has comments.** A control for a set that is
empty is a control that teaches people it does nothing.

## Floating comment markers retire

The inline anchor in the prose stays — that is where a thread lives. What goes is the floating
marker/card layer over the document.

Hovering an anchor shows **a small popover: who, when, the first line, and one control that opens
the thread in the right pane.** The popover previews; the pane reads. It must not take the caret,
must not reflow the prose, and must survive the anchor being partially or wholly removed — the
anchor-liveness states (live / partially-removed / removed) already exist and the popover renders
them rather than hiding.

**Touch has no hover**, so on a touch surface the anchor opens the thread directly. Name this in
the plan; it is the sort of thing that gets discovered on a phone after merge.

## Panes resize and collapse

Both side panes. Drag to resize within sensible bounds; a control to collapse.

**Left collapsed is the compact outline that already exists** — the miniature of one rule per
heading, revealing its title on hover. Not zero width. That form is already built and already
correct, so "collapsed" and "expanded" are two states of one component rather than a new one.

**Widths are reader-local and never recorded.** They live where the read ledger lives — outside
the record, per reader. Reading never writes.

**The measure must re-centre, not slide under an overlay.** The existing dock does this by changing
the body's padding so the text column re-centres in what is left. A resizable pane makes that
reservation dynamic rather than a fixed clamp, which is the one genuinely fiddly part of this
slice. The rail/dock breakpoint band has produced a buried-surface bug before — the CSS carries the
war story — so re-derive that geometry rather than adapting the existing rules by eye.

## The masthead

Removals, all of them outright:

**INVITE AGENT** — already ruled: invitation is a mention, not a control. **Precondition:** confirm
the mention path is honest before the button goes. The retirement was always coupled to the
silent-mention-degradation fix, and removing a bad door before the good door works leaves no door.

**The keyboard shortcuts button** — replaced by discoverability, which is a real requirement and not
a gesture at one. The enforceable form: **every shortcut is discoverable at the place its action
lives** — the control's tooltip names its key. Which means the plan must *enumerate the shortcuts*
and give each one a home; any shortcut whose action has no control either gains one or is cut. A
list nobody can find is not better than an index; it is worse, because the index at least existed.

**The "documents" text link becomes an icon** in the top-left, keeping its accessible name.

What remains: the documents icon, the record name, the seat avatars, three pane buttons (Changes,
Comments when non-empty, Notifications), the theme toggle, and the record menu.

**A warning the CSS already carries, in capitals because it has bitten:** `.masthead-inner` is a
three-track grid *because it has three children*, and adding a child without widening the template
silently wraps it onto an implicit second row. **jsdom does no layout, so the entire test suite is
blind to this class of mistake.** This slice changes the children. Update the template, then open
the actual page and look at it.

## Retirements

- the right-gutter thread rail
- the floating comment marker/card layer
- the attention popover
- the keyboard-help popover and its trigger
- the INVITE AGENT control
- the "documents" text link, in favour of an icon

## Gates

Red-first; mutation checks at gate granularity.

1. **Three panes, no fourth surface.** With a document that has comments, threads, unread activity
   and notifications all present, the window contains exactly three panes and no rail, no floating
   marker layer, and no popover other than the anchor preview.
2. **One root at a time.** Opening Comments closes Changes and vice versa; the layout reservation
   is applied exactly once.
3. **The stack pops.** Comments list → a thread → back returns to the list with its scroll position;
   close from any depth dismisses the pane and the next open starts at the root.
4. **The Comments button is absent when the document has no comments**, and appears without a
   reload when the first one arrives.
5. **Resize re-centres the measure**, and the text column is never occluded by a pane at any width
   or breakpoint — asserted at the dock breakpoint band specifically, where this has failed before.
6. **Pane widths are reader-local**: a full resize/collapse/reload cycle leaves the transaction
   directory byte-identical.
7. **The anchor popover does not take the caret** and does not reflow the prose; a partially-removed
   anchor still previews, with its liveness stated.
8. **Every shortcut has a home.** A test enumerates the registered shortcuts and asserts each one
   is named by a control's accessible description — the gate that makes "discoverable instead" a
   fact rather than an intention.
9. **The masthead grid has as many tracks as children**, plus a human looking at the rendered page,
   recorded in the report.

Mutation checks: leave the rail in place → gate 1 red. Let both roots open at once → gate 2 red.
Persist pane widths into the record → gate 6 red.

## Files

- `tools/newsprint/web/index.html` — masthead children; removals
- `tools/newsprint/web/newsprint.css` — three-pane geometry, resizing, collapse states, masthead
  grid; deletion of rail, marker layer, attention popover, keyboard-help popover
- `tools/newsprint/web/pane-stack.tsx` — new: the stack, its sticky header, the three roots
- `tools/newsprint/web/comments-root.tsx` — new: thread list, open/resolved tabs (largely the
  rail's logic, relocated)
- `tools/newsprint/web/attention-panel.tsx` — becomes the Notifications root; popover shell removed
- `tools/newsprint/web/changes-pane.tsx` — title and close move to the stack header
- `tools/newsprint/web/anchor-preview.tsx` — new: the hover popover
- `tools/newsprint/web/main.ts` — pane ownership, reader-local widths, shortcut registry exposure
