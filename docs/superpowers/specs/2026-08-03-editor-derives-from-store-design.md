# The editor derives from the Store - design

Implements [ADR 023](../../decisions/023-editor-derives-from-store.md). The ADR carries the
decision and why B and C were rejected; this is the shape of the work.

## The problem, in one line

The live surface holds two derivations per browser - the Store's canonical replay and the editor's
own arrival-order fold - and they disagree at a coincident anchor, so the screen drifts from the
record and a reload changes the text.

## Architecture

**The Store becomes the sole materializer.** The editor keeps everything that is genuinely its
own - History, decorations, selection anchors, the DOM binding, the input pipeline - and stops
owning a document. The doc arrives as a transition.

```
     wire (butler SSE)
         |
    Client.integrate            <- dedup by filename, Lamport clock
         |
    Store.applyExternal         <- canonical order, SUFFIX-REPLAY fast path (new)
         |
    transition: { doc, changedChunks, lineage, prevLineage }
         |
    editor (view)               <- reconcile + caret restore; no doc of its own
```

The seam the editor consumes is a transition, not a transaction. That is the point: a transaction
has to be *integrated* (an act with an ordering policy), a transition has already been integrated
and only has to be *shown*.

## Components

### 1. Suffix replay in the Store (the load-bearing piece)

Today `Store` re-derives by replaying the whole log from base and memoizes the result; every
mutation invalidates the memo, so the next read is O(log size). Under this design the doc is read on
every peer transaction, so that cost moves onto the peer-keystroke path and would violate ADR 022.

The fast path:

- **In-order arrival** (the transaction sorts after everything already in the log): apply
  incrementally onto the memoized doc. O(its ops). No replay.
- **Out-of-order arrival** (it sorts into the middle): re-materialize from its insertion point
  only - replay the suffix of the log from that point over a doc snapshot taken there. Bounded by
  the concurrency window, not by record size.
- Retaining a snapshot per log position is not required; retaining the memoized doc plus the
  ability to replay from the *earliest out-of-order insertion point seen since the last snapshot*
  is enough for the realistic case. The exact retention policy is an implementation choice the plan
  should settle with measurements, not guess here.

### 2. The editor as a view

`MountHandle`/`Editor` lose doc ownership. The existing `applyExternal` contract does not vanish -
it is inherited by the transition consumer, and every clause still has to hold:

- no History entry (a peer's edit is never in your undo stack)
- no `onCommit` (no echo back onto the wire)
- `subscribe` still fires (the UI must repaint)
- **the local caret survives**, via the anchor snapshot/restore pair

That last one has already bitten once on this surface: `refresh()` shipped without it and a peer
merely moving their cursor dropped the local caret to block start
(`packages/view-dom/src/mount.refresh-caret.test.ts`). Any new repaint path inherits that
requirement, and the plan must not treat it as implied.

### 3. Local edits

A local edit still commits through the Store (it already does - `Client.commit`). The editor must
not optimistically hold a doc the Store has not seen; the round trip is local and synchronous, so
there is no latency argument for an optimistic copy. This is what makes the divergence
unconstructible rather than merely tested-against.

## Gates

1. **Order-free differential.** Same op set, N shuffled delivery orders, byte-identical
   materialization. This is the test that would have caught the original finding years ago and it
   belongs in the fuzz package regardless of anything else here.
2. **Suffix-replay call counts** (ADR 022 shape): spy on calls, not wall time. A peer transaction
   arriving in order must not trigger a full replay; an out-of-order one must replay only from its
   insertion point. Both the aged-record fixture and a realistic-concurrency fixture, in-order and
   out-of-order.
3. **Contiguity gates re-run** on top of the new path, since the ordering decision is exactly what
   contiguity depends on.
4. **Deletions, not adjustments.** `packages/view-dom/src/mount.sibling-order.test.ts` and
   `tools/collab-proto/test/sibling-order-live.test.ts` are characterization tests of the current
   divergence and say so in their own comments. When this lands they are deleted.
   **If either characterization test can be made to pass by adjusting it, the work isn't done.**

## Sequencing - settled

**The concurrency fixture is built here; Duel inherits it.** Duel does not gate this work, and the
dependency runs the other way: editor-derives-from-Store makes the Duel slice *cheaper*, because its
gates stop needing any equivalence machinery - there is nothing left to be equivalent to. Blocking
this on Duel would be sequencing backwards.

So this work builds the minimum two-seat concurrency fixture it needs - scripted interleavings,
in-order and out-of-order arrivals, enough to drive the call-count gates and the shuffle-order
materialization property - under a name of its own (`concurrency-fixture` or similar). When the Duel
slice arrives it **extends that fixture** rather than birthing its own, and the roadmap's Duel line
should be repointed at it when the record is corrected.

**Suffix replay is a shipping gate, not a follow-up.** It lands in the same change or the change does
not land. A fix for an ADR-022-family bug that introduces an ADR-022 violation is not a fix.

## Carried notes - for whoever grooms the record next

- **The revert feature just got cheaper.** `reconcileOverLive` being pre-built selective-undo
  machinery means the memoir's revert row (post-launch, doctrine already banked: revert is an
  attributed counter-write, never history rewriting) has part of its model half already existing.
  Worth noting wherever the revert row lives.
- **`rebase` wants a comment at its definition** recording that its live role is selective undo, so
  the next session does not rediscover it as "the rule nobody calls" and re-litigate this. Part of
  the implementation work, not a doc chore.
- **Roadmap row, for the groom:** *"synchronous local writes / reconcile-axis — deferred render
  accumulations and multi-entry integrates currently re-reconcile O(blocks); pinned by
  `packages/view-dom/src/setdoc-scaling.test.ts`; the real fix reopens the ADR 023 boundary
  amendment as its own slice."* The pins tighten when local keystrokes reach the Store
  synchronously — going red is the tripwire firing correctly.
- **Parking-lot row, born from the Critical this branch's final review caught:** *"record fsck —
  duplicate `PositionId` detection in `zettel stat` or a `check` verb."* A seam bug wrote a duplicate
  id into an append-only record and only a top-tier review caught it. A cheap integrity tripwire over
  the one invariant the whole model stands on should exist independent of any editor's correctness:
  the record survived this because the review existed, and the next one should be caught by the
  record's own tooling.
- **Roadmap row, for the groom:** *"homepage surface + seam-demo: migrate-or-retire; resolution
  expected via Revision 4 retirement; pinned by `packages/view-dom/src/mount.sibling-order.test.ts`
  and `tools/collab-proto/test/sibling-order-live.test.ts`."* Debt belongs where debts live, not only
  inside an ADR.
- **Second roadmap row, for the groom:** every `tools/*` directory other than `newsprint` is still
  outside the root typecheck's project references, so `pnpm -w typecheck` is silent about all of
  them. This branch fixed only the directory it migrated; the general hole is its own row.
- **The roadmap's sibling-order line needs correcting, not updating** - it reads as though the rule
  were unwritten. Julian owns the correction. Suggested wording: *"the sibling rule existed all
  along - rebase, the selective-undo reconciler - and the gap was that the live path called neither
  it nor canonical replay. Closed by ADR 023: the editor derives from the Store."*

## Non-goals

- Changing `apply`'s placement rule. Rejected in ADR 023 on measured evidence.
- Making `rebase` part of live integration.
- Presence, transport, and E2EE. Untouched by this.
