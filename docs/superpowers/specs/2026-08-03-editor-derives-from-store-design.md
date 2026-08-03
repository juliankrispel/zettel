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
   divergence and say so in their own comments. When this lands they are deleted. If either one can
   be made to pass by adjusting it, the work is not done.

## Open dependencies - to settle before planning

- **The "Duel" harness does not exist.** It appears exactly once in the roadmap record, as a
  *planned* slice ("only if the Duel slice has landed and its walk has passed"), and there is no
  code, fixture, or bench by that name. Gate 2 needs a realistic-concurrency fixture; either the
  Duel slice lands first, or this work builds the minimum fixture it needs and says so. This is a
  sequencing question for the owner, not something to assume.
- **`rebase` wants a comment at its definition** recording that its live role is selective undo
  (ADR 023 has the finding; `packages/model/src/rebase.ts` should carry a pointer, so the next
  session does not rediscover it as "the rule nobody calls" and re-litigate this).
- **The roadmap's sibling-order language needs correcting, not just updating.** The line reads as
  though the rule were unwritten. It is written - in `rebase`, for selective undo - and the real gap
  was that the live path called neither it nor canonical replay. The correction is a record edit and
  belongs to whoever holds a seat.

## Non-goals

- Changing `apply`'s placement rule. Rejected in ADR 023 on measured evidence.
- Making `rebase` part of live integration.
- Presence, transport, and E2EE. Untouched by this.
