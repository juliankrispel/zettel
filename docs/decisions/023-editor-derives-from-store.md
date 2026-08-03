# ADR 023 - The editor derives from the Store

- **Status:** Accepted 2026-08-03
- **Relates to:** [ADR 012](012-undo-barriers-and-delivery-order.md) (delivery order, agent-name-ordered LWW),
  [ADR 015](015-doc-serialization-format.md) (the digest criterion),
  [ADR 017](017-mount-transaction-seam.md) (the mount transaction seam),
  [ADR 021](021-silence-at-a-boundary.md), and
  [ADR 022](022-keypress-derived-state-locality.md).

## Decision

The editor's document is **derived from the Store's canonical materialization**. The mount stops
folding peer transactions into a doc of its own in arrival order; independent integration is
retired from the live collaboration surface.

One record, one materializer. Every view consumes transitions from it.

**The forbidden pattern, so the collapse cannot quietly un-collapse: no code outside the Store may
place a run. A second materializer is a regression, not an option.** This is the sentence to point
at when someone reaches for a convenient direct mutation in `applyExternal`'s successor - the
divergence this ADR removes was not introduced maliciously, it was introduced by a reasonable-looking
integration path growing its own copy of the doc.

## Context - the finding this ADR exists for

Two seats typing one character each at the same offset in `hello` left one screen showing
`" heBAllo"` and the other `" heABllo"`. Measured on two real mounts through the real
`applyExternal`, pinned by `packages/view-dom/src/mount.sibling-order.test.ts`. No character is
lost and the divergence is anchor-local: concurrent inserts at *different* offsets stay order-free.

The exhibit is `spliceRuns` in `packages/model/src/ops.ts`, which places inserted content
**immediately after its anchor, unconditionally**. Whoever applies second lands closest to the
anchor and pushes the other right, so arrival order decides the text.

The live surface then made this reachable by holding **two** derivations per browser.
`Client.integrate` -> `store.applyExternal` re-derives by canonical replay and converges;
`editor.applyExternal` folds in arrival order and does not. The sharp consequence is not the two
screens disagreeing - it is that **within one replica the screen disagrees with the durable
record**, so a reload silently changes the text and nothing says so.

ADR 017 accepted arrival-order integration *knowingly*, and `packages/editor-core/src/store.ts`
records why: it is "right for the DOM mount (a single local seat; the ADR accepts that
coincident-anchor *order* under raw delivery is undecided)". Live co-typing retires the single-seat
premise. ADR 022 had already named the failure shape: *"'No realistic op reaches here' is not an
acceptable invariant; it is only a claim waiting for undo, collaboration, or a UI pass to disprove
it."* Collaboration disproved it.

## Why A, and not an equivalence

Under this decision the divergence class does not get *fixed* - it becomes **unconstructible**. The
gate we would otherwise have wanted ("editor doc equals Store doc after every external transaction")
turns trivially green forever, because there is no second doc to disagree.

**Rejected - B, rebase inside `applyExternal`.** It would have used a real rule (see below) and kept
integration incremental. It is rejected because it keeps the class alive as a *tested equivalence*:
rebase-in-applyExternal must produce exactly canonical materialization for every op kind, including
every op kind added later. That is a correctness tax on all future vocabulary, enforced only by how
good the gate suite stays - and this project has just spent a week learning what happens to
"the equivalence holds" claims that nobody re-audits.

There is also a public-honesty alignment. The correspondence with Alex states that writes are never
transformed or rebased. Under A the live path stays clean of transform machinery. Under B we would
re-import a rebase step into the hot path and keep that sentence true only on a technicality.

**Rejected - C, a placement tie-break in `apply`.** The model already has its convergence rule and
does not need a competing second one. This was not rejected on taste; it was measured. Implementing
a `pidCompare` skip-while-greater tie-break in `spliceRuns` and re-materializing every record gave:
three records byte-identical, and `site/homepage.zettel` **mangled** - the phrase "is recorded as
operations against those named positions" relocated into the middle of the word "projection"
(`projecti` + phrase + `on`). It also turned 21 tests red, including
`packages/fuzz/src/regressions/001-coincident-insert-tiebreak.test.ts`, the regression that pins the
existing tie-break, flipping `"a12b"` to `"ab12"`.

The cause is worth recording so nobody retries it: `pidCompare` (`packages/model/src/ids.ts`) orders
**agent name first**, then counter. RGA's skip-while-greater walk is only correct when descendants
always outrank their ancestors - true for a Lamport timestamp, false for agent-name ordering. A
descendant authored by an alphabetically-earlier agent sorts *below* its parent, so the walk skips
past non-siblings and lands inside an unrelated run.

## What `rebase` is actually for

Recorded here because this decision was nearly made on a wrong premise - that the sibling-order rule
had never been written. It had.

`rebase` (`packages/model/src/rebase.ts`) **is** a sibling-order rule, and
`regressions/001-coincident-insert-tiebreak.test.ts` pins it: two agents inserting at the same anchor
converge order-independently under rebase. `apply` alone is deliberately not order-free; rebase is
the concurrency primitive.

Its single production caller is `reconcileOverLive` in `packages/model/src/history.ts`, and that
function's own comment states the branch **never fires today**: it is pre-built machinery for the
deferred *selective* (non-contiguous) undo case. So `rebase`'s real role is **selective undo**, not
live integration - which is why nothing on the live path calls it, and why the editor had no rule.

## Conditions on this decision

1. **The fast path is suffix replay, with call-count gates.** A transaction sorting after everything
   seen - the overwhelmingly common case, since concurrency windows are seconds - applies
   incrementally in O(its ops), not O(log). One sorting into the middle re-materializes from its
   insertion point only, bounded by the concurrency window rather than record size. Gates are
   spy-based op counts per ADR 022, over in-order and out-of-order arrivals. `changedChunks` exists
   precisely so views consume transitions incrementally; this asks the pipeline to do what it was
   designed for, one layer earlier.
2. **Pre-committed fallback, with numbers.** If the harness shows suffix replay cannot hold the
   keypress budget at realistic concurrency, B returns to the table with its basis-frontier seam and
   its equivalence gate - and that decision goes back to the owner with the measurements attached.
   This ADR is not a commitment to A at any cost.

## Consequences

- The editor no longer owns a doc. `MountHandle`/`Editor` keep History, decorations, selection
  anchors and the DOM binding; the doc arrives from the Store.
- `applyExternal` as an independent integration path leaves the live surface. Its
  contract - integrate without History, without `onCommit`, preserving the caret - is inherited by
  whatever consumes Store transitions.
- The Store's replay must gain the suffix fast path *before* this is load-bearing, or ADR 022 is
  violated by peer keystrokes. Condition 1 is a gate on shipping, not a follow-up.
- `packages/view-dom/src/mount.sibling-order.test.ts` and
  `tools/collab-proto/test/sibling-order-live.test.ts` are characterization tests of the CURRENT
  divergence. When this lands they should be **deleted**, not adjusted: the behaviour they describe
  becomes unconstructible.
