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

Under this decision the divergence class does not get *fixed* - it becomes **unconstructible** on any
surface that derives from the Store. The gate we would otherwise have wanted ("editor doc equals
Store doc after every external transaction") turns trivially green forever, because there is no
second doc to disagree. (Scope, learned in implementation: that is currently newsprint only — see
the Consequences.)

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

   *Corrected 2026-08-03 (final whole-branch review).* That last sentence describes an intent this
   decision did not deliver. Nothing on the implementing branch consumes `changedChunks` at any
   layer, and on one scene the render path stopped being ABLE to — see "Priced honestly, part two"
   below, which measures it. The Store-side half of condition 1 (suffix replay, bounded apply
   counts) IS delivered and gated (`packages/fuzz/src/store-scaling.test.ts`); the view-side half
   is a named, measured debt with a gate of its own.
2. **Pre-committed fallback, with numbers.** If the harness shows suffix replay cannot hold the
   keypress budget at realistic concurrency, B returns to the table with its basis-frontier seam and
   its equivalence gate - and that decision goes back to the owner with the measurements attached.
   This ADR is not a commitment to A at any cost.

## Amendment (2026-08-03): what "derives" means against a batching scheduler

The consequence list below was written assuming local edits round-trip through the Store
synchronously. They do not. `tools/newsprint/web/main.ts` wires `editor.onCommit` into a commit
scheduler that idle-batches keystrokes and **never flushes while composing**, so between a keystroke
and its flush the Store does not hold what the user just typed. Rendering `client.doc` at that moment
would discard their typing — found by review before it shipped, not after.

**"Derives" means the editor renders the Store at flush-safe boundaries.** Between boundaries the DOM
may be ahead of the Store by the user's own unflushed keystrokes, and behind it by peer transactions
pending render — both gaps bounded by the boundary rule: peer arrival expedites the flush when
composition permits, and composition end is always a boundary. The Store and allocator learn of every
transaction at arrival, unconditionally; only rendering waits. The original consequence list assumed
synchronous local round-trip and was wrong about the shipped scheduler — this amendment supersedes it.

Two structural rules follow, and they are what make the boundary rule safe rather than merely quiet:

1. **Learning is decoupled from rendering.** A peer transaction is applied to the Store and
   clock-observed (`alloc.observe`) immediately on arrival, always, regardless of editor state. Clock
   correctness must never wait for paint. This also closes the channel `tools/newsprint/web/writes.ts`
   deliberately used — routing Client-minted same-agent ids through `applyExternal` purely to advance
   the editor's allocator.
2. **Peer arrival advances the boundary.** Pure "render only when clean" starves: a fast typist keeps
   the scheduler dirty and never sees peer ink, which is unacceptable in exactly the co-typing scene
   this exists for. So a peer transaction arriving while dirty *requests an expedited flush* —
   immediately when not composing, at `compositionend` otherwise — and only then renders. Data loss
   becomes unconstructible, because `setDoc` is only ever called after the flush that folds pending
   local edits in. The stall is bounded at "end of the current burst or composition", never "whenever
   the typist rests". The deferral machinery is the EXISTING composition gate extended to hold "peer
   render pending"; do not build a sibling gate.

   *Clarified 2026-08-03, after this was misread once:* one authority on composition state; render
   policy may live in a dedicated module that consults it — what is forbidden is a second tracker,
   which is what "sibling gate" meant. Two things tracking "is a composition open" is the
   two-authorities pattern in miniature, the exact shape this ADR exists to kill one level up. A
   separable, testable boundary-policy module is fine and actually good. Composition state is
   readable in many places and writable in exactly one.

**Priced honestly:** expedited flushes mean smaller, more frequent transactions during active
co-typing sessions specifically. That is a record-granularity cost, not a correctness cost; undo is
unaffected (units come from dispatch); and it occurs only when a second hand is present. Accepted.

Rejected alongside: flushing before every render (cannot work mid-composition, and defeats batching
everywhere instead of only under concurrency), and keeping a local fold on top of the Store doc (a
second fold on the hot path is the disease this ADR cures).

## Priced honestly, part two (2026-08-03): the render cost of a peer arrival mid-burst

The expedited-flush pricing above is accurate and was measured. A SECOND cost lands on the same
scene, was not noticed until the final whole-branch review, and is larger. Recording it here
because "shipping it unmeasured and unnamed" is the thing this branch's own war-story standard
forbids.

**The mechanism.** `packages/projection/src/projector.ts` trusts `changedChunks()` only for a
lineage-verified TRUE SUCCESSOR of the store it last projected — one whose `prevLineage` is
IDENTICAL to the store the mount last rendered. Anything else takes `resetIncrementalState()` and
an O(chunks) rebuild. That guard is correct — it is what stopped a foreign doc from being served
through a stale cache. The active-typist path breaks it the way this section originally described:
the mount still folds local keystrokes into a doc of its own between flush boundaries (which the
amendment above explicitly permits), so the moment the user has typed since the last render, the
mount's doc and the Store's doc are on different object chains. `setDoc(client.doc)` then hands the
projector a non-successor.

*Corrected 2026-08-03 (owner-authorised correction, post-merge review).* This section originally
stopped at the active-typist path and closed with "the idle-reader case, which is most reading, is
unaffected." That claim was measured against exactly one arrival shape — a single in-order peer
transaction, the only shape the original gate drove — and is FALSE outside it. The identical
mechanism fires for an idle reader too, whenever more than one internal `apply()` step lands inside
the Store's replay between two renders, because `prevLineage` records only the immediately
preceding step, not the store the mount last saw several steps back:

- **a single `store.applyExternal` call carrying more than one peer entry.** `refresh()` folds an
  entire `fresh` batch into one `client.integrate` call — ordinary newsprint behaviour whenever the
  butler has more than one new file at poll time, not a rare race. Each entry costs its own
  internal `apply()`; the resulting store's `prevLineage` points at the intermediate store after
  the first entry, not at what the mount last rendered, so the guard resets and rebuilds every
  block.
- **an out-of-order arrival** — a peer entry whose seq is lower than one already integrated.
  `applyExternal`'s `invalidateFrom` rolls the memo back to the nearest checkpoint at or before the
  new entry's insertion index and replays forward through it, which is again more than one `apply()`
  step when anything was integrated after that point. A render deferred by an open composition
  (the amendment's own boundary rule) accumulates exactly this shape into a single later `setDoc`.

The existing gate drove only one in-order arrival, so it was structurally blind to both — the same
defect shape this section exists to disclose. A section written to price a debt honestly had
understated it.

**Measured**, real `createStore` + real `mount`, `MountHandle.touched()` per pass, swept over
8 / 40 / 200 blocks:

| path | blocks reconciled |
|---|---|
| cold mount | n |
| `setDoc`, **idle reader, single in-order arrival** (nothing typed since the last render; the one shape the original gate exercised) | **1** |
| `setDoc`, **idle reader, two-entry integrate** (one `applyExternal` call carrying two peer entries, n=8/40/200) | **n** |
| `setDoc`, **idle reader, out-of-order arrival** (a peer entry with a lower seq than one already integrated, n=8/40/200) | **n** |
| `setDoc`, **active typist** (one local keystroke folded in place) | **n** |
| the next local keystroke after any of the above `setDoc`s | 1 (recovers — a true successor again) |

So during active co-typing this is roughly one full reproject+reconcile per peer flush (~2/s per
peer), where the pre-branch `applyExternal` path reconciled 1. **Corrected: the idle-reader case is
unaffected only for a single in-order arrival — the case the original gate happened to exercise,
not the general case.** A two-entry integrate or an out-of-order arrival costs an idle reader the
full record too, and both are ordinary consequences of the batching scheduler this ADR's amendment
already describes, not exotic inputs.

**Not a correctness bug** — `incremental-gate.test.ts` gate 5 already pins that the fallback path
produces a correct tree. It is cost, and it is on the exact scene this decision exists for.

**Status: named debt, gated at its real value.** `packages/view-dom/src/setdoc-scaling.test.ts`
pins all six rows above. The active-typist, two-entry-integrate, and out-of-order rows all assert
`n`, not the number we want — the same move `packages/fuzz/src/keypress-scaling.test.ts`'s "KNOWN
GAP" test makes, so a change that makes any of them worse goes red and a fix that closes one has a
target to flip. **When a row goes red because its number got SMALLER, that piece of the debt was
paid: tighten that row's assertion. Strike this section only once every row above reads 1 — never
widen a row to keep it green.**

Closing it properly means keeping the editor's doc ON the Store's lineage, i.e. not folding
locally at all, which requires local keystrokes to reach the Store synchronously while only the
WIRE stays batched. That is an amendment to this decision, not a fix — it is the same question the
amendment above answered the other way, and it should be re-opened with these numbers attached
rather than folded into a review pass.

## Consequences

- The editor no longer owns a doc. `MountHandle`/`Editor` keep History, decorations, selection
  anchors and the DOM binding; the doc arrives from the Store.
- `applyExternal` as an independent integration path leaves the live surface. Its
  contract - integrate without History, without `onCommit`, preserving the caret - is inherited by
  whatever consumes Store transitions.
- The Store's replay must gain the suffix fast path *before* this is load-bearing, or ADR 022 is
  violated by peer keystrokes. Condition 1 is a gate on shipping, not a follow-up.
- **Scope (amended 2026-08-03, after implementation; narrowed 2026-08-19 by retirement).**
  The divergence class is unconstructible on surfaces that derive from the Store — currently
  **newsprint only**. The bespoke homepage tool retired by deletion on 2026-08-19, closing that
  surface's copy of the class by retirement rather than repair. It remains constructible only on
  `tools/collab-proto/web/seam-demo.ts`, which still folds peer transactions in arrival order
  through `MountHandle.applyExternal`. That remaining residue is pinned by
  `packages/view-dom/src/mount.sibling-order.test.ts` and
  `tools/collab-proto/test/sibling-order-live.test.ts`, which are therefore **kept, not deleted** —
  they stop being characterization of a defect and become tests of a named debt.

  Those pins going red when the seam demo migrates or retires is the intended tripwire, not a
  regression: it means the last debt was paid and the pins have outlived their subject. The
  original consequence claimed deletion because it assumed one live surface; the plan and this
  ADR both treated "newsprint = the live surface" as self-evident and wrote it nowhere, which is
  how the scope gap survived review.

  **Closed 2026-08-23 (row 74): the last debt is paid.** `tools/collab-proto/web/seam-demo.ts`
  retired by deletion, so the divergence class is now unconstructible on every surface — the
  Store (`packages/editor-core/src/store.ts`) is the only materializer, everywhere. The tripwire
  fired exactly as this section ruled: `packages/view-dom/src/mount.sibling-order.test.ts` was
  deleted whole (its second test was row 1's control and has no meaning without it), and
  `tools/collab-proto/test/sibling-order-live.test.ts` kept only its Store row — its editor-leg
  rows were model-level simulations that would have stayed green forever, and green pins on a
  dead surface are the settling-in this ruling exists to prevent. Residue worth naming: with the
  seam demo gone, `MountHandle.applyExternal` itself has no production caller (board row 85).
