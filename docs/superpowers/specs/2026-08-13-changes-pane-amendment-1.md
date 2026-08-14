# Amendment 1 to "The changes pane" — the lane mark

**Date:** 2026-08-13
**Amends:** `docs/superpowers/specs/2026-08-13-changes-pane-design.md`, § "One lane mark, three
depths"
**Scope:** `tools/newsprint`. No model changes, no record bytes.
**Status:** accepted. The original section is superseded by this one; everything else in that spec
stands unchanged.

## Why

The lane mark shipped exactly as specified — resting hairline, amber when changed, initials on
hover, with the retired avatar's geometry claims travelling correctly. **The specification was
wrong**, in three ways that only became visible on a real page.

**The resting state carries no information.** "This block has a recorded hand" is true of every
block in the document, so a mark that means it is a mark beside everything, always. A reader
learns within a day that the lane is furniture and stops looking at it — which is the worst
possible outcome, because the lane is where the amber state has to work.

**The hover depth leads nowhere.** Initials on hover was defensible only because clicking was
supposed to scope the changes pane to that block. That half is not wired, so the merged mark
currently reproduces the exact defect that retiring the standalone avatar was meant to fix: it
tells you a name and offers nothing to do about it.

**A horizontal dash is the wrong shape.** The original section said "a hairline rule" without
naming an orientation, and a short horizontal rule in the left margin reads as list furniture —
in a document full of lists it is confusable with a bullet. It also says nothing about how much of
the page the mark refers to.

There is a fourth problem the original section did not consider at all: **the gutter already has a
tenant.** The contents outline sits immediately left of the lane, so an always-on mark puts a
column of identical dashes between the outline and the prose, competing with the one piece of
gutter furniture that earns its place.

## The amendment

The mark is not three depths of an always-present object. It is **absent by default and present
only when it has something to say.**

| State | Shows | Means |
|---|---|---|
| Default | nothing | — |
| Changed | a **vertical** rule in amber, spanning the block's height | changed since you last read (reader-local) |
| Hover, on a present mark | the seat's initials, today's pill | who |
| Click, on a present mark | scopes the changes pane to this block | why |

Three consequences worth stating so they are not rediscovered:

**A mark now means something, and so does its absence.** On a record you have read the lane is
empty and the contents outline has the gutter to itself. On a record with fresh ink there are a
few marks and every one is worth looking at.

**The rule is vertical and spans the block** because the extent is information: it says *this
block, this much of it*. This is also what stops it reading as prose furniture.

**Hover is conditional on click existing.** If the click-to-scope wiring is not landing in the
same change, the initials pill does not land either. A preview of a destination that does not
exist is the defect this amendment is fixing, not a partial delivery of the fix.

## What does not change

The `lit` set is still supplied by the caller from the reader-local read ledger, never derived in
the painter and never persisted there. The painter still clears every mark it is not told about,
so a stale mark cannot survive a repaint. The geometry claims still travel — the blockquote offset
and the sub-760px fallback where the lane collapses and the mark moves above its block — and they
now apply to the amber state alone, since it is the only state there is.

## Gates

Red-first. Mutation checks at gate granularity.

1. **An unchanged block has no mark.** Over a document where the reader has seen everything, the
   editor contains zero lane marks — asserted on the rendered result, not on the data. Negative
   arm: a document with fresh ink has exactly as many marks as it has changed blocks.
2. **The mark spans its block.** A mark on a five-line block is taller than a mark on a one-line
   block. This is the gate that fails if anyone reinstates a fixed-height dash.
3. **Click scopes the pane** to that block, and the pane's scoped line names it.
4. **Hover shows initials only where a mark exists**, and never on an unchanged block.
5. **The geometry claims survive, again.** The blockquote offset case and the sub-760px fallback
   assert against the amber state.
6. **Reading the document does not repaint marks into existence.** Marks clear when the ledger
   says the block has been read; a repaint with a stale `lit` set cannot resurrect one.

Mutation checks: paint a mark on every block → gate 1 red. Give the mark a fixed height → gate 2
red. Drop the click handler → gate 3 red.

## Files

- `tools/newsprint/web/newsprint.css` — `[data-lane-mark]::after` becomes a vertical rule, painted
  only under `[data-lane-lit]`; the resting rule is deleted; the narrow-viewport fallback follows
  the lit state
- `tools/newsprint/web/attribution.ts` — `applyBlockCaptions` stops emitting `data-lane-mark` for
  unchanged blocks; the docstring's three-depth description is replaced by this table
- `tools/newsprint/web/main.ts` — click on a lane mark scopes the changes pane
- `tools/newsprint/web/changes-pane.tsx` — accepts an externally-driven scope
