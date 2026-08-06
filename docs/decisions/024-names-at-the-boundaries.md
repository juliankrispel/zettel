# ADR 024 - Names at the boundaries

- **Status:** Accepted 2026-08-06
- **Relates to:** [ADR 006](006-tombstones-cross-agent-convergence.md) (the live/full-space split
  that makes a name resolvable at all), [ADR 013](013-anchor-resolve-exactness.md) (the `Anchor`
  shape this ADR promotes from an internal convenience to a boundary contract),
  [ADR 021](021-silence-at-a-boundary.md) (a coerced reference is a silent one), and
  [ADR 023](023-editor-derives-from-store.md) (whose deferred render is the gap the presence
  incident fell into).

## Decision

**A reference that crosses a boundary is a name, never an offset.**

An offset is not a location. It is a *claim about a document version*, and the other side of any
boundary always has a different one - later, earlier, or merely different. The number survives the
crossing; its meaning does not.

Boundary here means any seam where a reference is handed to something that does not share the
sender's document state: a wire frame, a CLI's printed output, a verb's arguments, a stored
pointer, a message to another process. Inside one synchronous computation over one document,
offsets are ordinary loop indices and this ADR has nothing to say about them.

The corollary, which is where the rule earns its keep:

**A reference that cannot be resolved is refused or dropped - never repaired.** Repairing an
offset means guessing which version its integers meant, and that guess is the failure mode this
ADR exists to remove. The receiving side either resolves the name against the document it actually
holds, or it does nothing and says so.

## Context - three independent instances

This ADR is written on the third confirmation. Two made it gate-physics doctrine; the third makes
it a law with a number.

**1. CLI output (the sed/awk incident).** A document rendered to a terminal is a projection, and a
line number in that projection is an offset into a rendering, not a reference to content. An agent
that reads `zettel read` output and edits by line number is addressing a version that has already
moved. The standing artifacts are `zettel read --handles` and the block-handle argument every
write verb takes - see task-board row 24, *"the door with no key"*, and `help.ts`'s instruction to
copy a handle *verbatim*. *(Provenance note: the incident itself is Julian's, from a working
session; searching the tree and the records for it turned up only the surviving design - the
handle contract - and not the incident. Recorded as named rather than as verified, because a
citation nobody can follow is worse than an honest gap.)*

**2. The revise handle contract** (`docs/revise-verb-brief.md`, 2026-08-02). The verb takes a block
handle and the desired end state - *"No offsets, no ranges, no character counting anywhere in the
caller's world."* Its mechanics state the rule exactly: *"Offsets exist for microseconds as loop
indices while aligning the diff to the id list; nothing written or stored addresses by offset. The
transaction speaks entirely in names."* Attribution survival and comment-anchor survival are not
separately engineered there - they fall out of the keep runs, which is what naming buys.

**3. The presence wire** (this ADR's exhibit; see the war story *"One defect, two costumes"*,
2026-08-06). The live co-typing channel carried `from`/`to` as integers. One defect, two field
symptoms, both found by Julian walking two windows and both reproduced by construction afterwards:
a remote caret that painted onto the first character of the *following block* while the reader's
render was deferred behind a composition, and a peer's selection that re-bound to unrelated text as
the reader edited - then revived over the wrong block after an undo.

## Enforcement

**First enforcement site:** `tools/newsprint/web/selection-presence.ts`'s module header, which
states the law in its own terms and is the pattern for the next boundary that needs it. Endpoints
are `Anchor`s (ADR 013's `{ ref, bias }`); the sender converts against the doc its own screen shows;
the receiver resolves against the doc *it* is about to render.

**The unresolvable case is the load-bearing half.** `resolveAnchor` ends its unknown-ref branch with
`return positionCount(doc)` - a foreign ref resolves to the end of the document. That is correct
where it lives, and it is a fail-open at a boundary: it would park a peer's cursor at the end of
your document and look exactly like a peer sitting there. Boundary resolvers therefore return
`null` for a name this side has never seen, and paint nothing. A tombstone is not an unseen name -
the reader has that character, it is merely dead, so it resolves to its collapse point.

**The principle applied to itself.** The butler's `/selection` handler refuses an offset-shaped
frame with a 400 rather than coercing it, and says why in its own source:

> A refusal rather than a coercion: an offset-shaped frame (this channel's previous format)
> cannot be repaired here, because repairing it would mean guessing which document version
> its integers referred to -- the guess that was the bug.

A relay that holds no document *cannot* resolve a name, and that is a feature: it forecloses the
repair. Where a refusal is the right answer, it is a loud one - and per ADR 021 that includes the
sender learning about it, which is why `ephemeral-post.ts` warns on a refused presence post even
though presence itself is advisory.

**Gates.** `tools/newsprint/web/presence-duel.test.ts` (two seats, real gestures, real render
boundary) and `tools/newsprint/web/selection-presence.test.ts`. Both were proven red against the
offset wire with measured values rather than assumed ones, and mutation-checked: restoring
`resolveAnchor`'s fail-open kills the unseen-name tests; naming a range's high end by the boundary
instead of by its last selected character kills the edge-insert test.

## What this ADR does not say

It does not forbid offsets. `Decoration`, the projection, the DOM reconcile and every keypress path
are offset-addressed and should stay that way - they are one computation over one document, and a
name would buy nothing there but indirection. The rule is about crossings.

It also does not claim the presence incident was inevitable-in-hindsight. Both symptoms had a
plausible competing explanation - an incrementally-patched decoration cache - and that explanation
was refuted by construction, not by argument (see the war story). The lesson the third instance
adds is not "we should have known"; it is that **positional addressing fails in a family of shapes
that look like unrelated bugs**, which is precisely why it needs a law rather than a habit.
