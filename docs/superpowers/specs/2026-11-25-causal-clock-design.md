# Causal clock for every last-writer-wins register

Date: 2026-11-25. Status: approved 2026-11-25; implemented on branch causal-clock.

## Intent

Zettel is headed for an open-source release as a framework anyone can build editors on.
Today, when two peers write the same register, the winner is the peer whose **name** sorts
higher. That holds for whether text is deleted, for marks, and for island properties. A
lower-sorting peer can therefore be permanently unable to delete text, or change a property,
that a higher-sorting peer has touched. With arbitrary peer names that is a correctness
defect, and it changes stored data, so it has to be settled before anything else is built on
top.

The fix: the later write wins, where "later" means a logical clock that every writer
advances past everything it has seen. Names only break exact ties.

## Goals

- Any peer that has seen a register's current value can always overwrite it.
- One ordering rule for every register in the framework, and the same rule the replay
  store already uses to order whole transactions.
- Applying the same set of transactions in any order still gives the same document.
- Third-party islands get the rule from the framework rather than writing their own compare.

## Non-goals

- Changing how concurrent inserts at the same spot are ordered. That is already decided by
  replay order.
  **Amended 2026-11-27:** this turned out to be true only for a host that uses the replay
  store, and no code in this repo does. `2026-11-27-insert-order-design.md` moves the
  ordering into the insert itself and makes position counters rank across peers.
- Removing retirement by name for marks (`MarkOp.target`). It stays; it is still the
  clearest way to replace one specific claim.
- Garbage-collecting tombstones, reviving the dormant `rebase` path, or any wire/transport
  work.
- Wall-clock time. The clock is logical only.

## Anti-goals

- Correctness must not depend on what a peer is called.
- No per-position state beyond what exists today. (This is why supersession by name was not
  chosen; see Approaches.)
- A reader must never have to know which comparison a given register uses.

## How it works

**The clock.** `TxMeta` gains an optional `clock: number`, a Lamport clock. A committing
peer sets it to one more than the highest clock it has seen, including its own. On
receiving a peer's transaction it raises its own high-water mark to that transaction's
clock. A missing clock reads as `0`.

**The stamp.** Every register write is identified by a stamp: the op id it already carries,
with the transaction's clock riding inside it as an optional `clock` field
(`Stamp = PositionId & { clock?: number }`). Identity (`pidEquals`,
`serializePositionId`) ignores the clock. One comparator, exported from `@zettel/model`:

```
stampCompare(a, b) = (a.clock ?? 0) - (b.clock ?? 0), then pidCompare(a, b)
```

*Amended while planning (2026-11-25):* the first draft kept the clock in separate fields
(`livenessClock`, `MarkOp.clock`). Carrying it inside the id means every place that already
stores or forwards a register's id carries the clock for free, so far fewer sites change and
none can forget it.

This is the same ordering as `compareOrder` in `packages/editor-core/src/store.ts`
(`seq`, then peer, then counter). The collaboration client's Lamport `seq` and this clock
are meant to be the same number.

**Where the clock is recorded.** `apply(doc, tx)` passes `tx.meta.clock` down to each op,
including into island slots (`ops.ts` slot recursion) and into `RunStore.applySplice`, so
both store backends see it. Code that mints ids does not change.

**The document's high-water mark.** `highClock(doc)` returns the highest clock on any stamp
in the document, slots and island properties included. It is derived, not stored: computed
by one walk the first time it is asked of a document, memoized, and carried forward by
`apply` in O(1). This is how an engine handed a document it did not build (a seed, a
`setDoc`, a snapshot base) knows what its next clock must exceed. *Amended while planning:*
the first draft stored it on `Doc`; a derived value cannot be dropped by one of the ~100
places that build a `Doc` literal, and needs no serialization change. *Amended after
review:* the value is an upper bound found by a structural scan of island properties (any
object carrying a numeric `clock`), never through an island type's `idsInProps`, so it does
not depend on which types are registered.

- *Text liveness.* The `livenessId` written onto a run is the op's `livenessId` with the
  clock attached. A delete or revive wins only when its stamp strictly outranks the run's
  current stamp.
- *Marks.* A `MarkOp`'s `id` gets the clock attached when the op is appended to the
  document's mark log. Every fold that picks a winner among competing marks uses
  `stampCompare`.
- *Island properties.* The model facet's `applyChange` receives the clock as a third
  argument, and each island attaches it to the op id it already stores for its registers.
  `highClock` finds stamps in island props by a structural scan, so any object in props with a
  numeric `clock` field is read as a stamp, and island authors must not use a field named
  `clock` for anything else.

**The sites.** `pidCompare` picks a winner at these places today; all move to
`stampCompare`:

| Register | Files |
|---|---|
| Text liveness | `model/src/ops.ts`, `model/src/reading-index.ts` |
| Marks | `model/src/marks.ts`, `model/src/attribution.ts`, `model/src/reading-index.ts`, `projection/src/mark-index.ts`, `editor/src/editor.ts` |
| Island properties | `island-table/src/index.ts` (row, column and merge liveness, all through `writeLiveness`), `island-figure/src/index.ts` (width), `island-comment/src/index.ts` (resolved, proposal decision, reactions) |

The reading index is two paths and both change: `foldTxn` stamps from `txn.meta.clock`,
`recomputeIndex` reads stamps off the document, and `Claim` / `MarkerRunFacts` carry the
clock. Every equality check that compares a run's liveness (`ops.ts`, `sumtree.ts`) compares
the clock as well as the id.

Uses of `pidCompare` that only produce a stable sort are left alone: canonical mark-log
order in `serialize.ts`, table row ordering, the rebase tie-break, and `retirerMap` in
`marks.ts` (display only). The table's merge-overlap pick (`island-table/src/index.ts`,
`resolveMerges`) also stays on `pidCompare`: a peer that wants its merge to stand can
remove the other merge first, and that removal is a stamped liveness write, so nothing is
unreachable.

**Who sets the clock.** The two engines in `@zettel/editor-core`:

- `txn-loop` (the mounted editor) mints its own clock: one past its document's high-water
  mark, for each local commit, undo and redo. `applyExternal` and `setDoc` raise the mark
  through the document.
- `store` (replay) invents nothing, as today. `commit(seq, …)`, `undo(seq)` and `redo(seq)`
  keep their signatures, and the `seq` the caller passes **is** the clock: the store writes
  it to `meta.clock`. Choosing a `seq` above the document's high-water mark is the caller's
  job; the store refuses a local commit whose `seq` is not (when the mark is above zero).
- A peer's transaction is applied with the clock in its own `meta`, never rewritten.
  `canonicalizeTxn` preserves it. If it has no clock it reads as `0`, whatever its
  `OrderKey.seq` says; see Old data.

At the ceiling (`MAX_CLOCK`, the largest safe integer) the mounted editor's writes are
stamped with the ceiling itself (`txn-loop`'s next clock is capped there), so they tie on
clock and name order decides; the replay store refuses local writes, because its log's order
key would tie on `seq` and let the name replay a local write before the peer write it was
built on. A peer that writes the maximum clock therefore pins the document to name order in
the loop and stops local writes through the store; this is a documented limit.

**Undo and redo.** These need a model API change. `invertWith`, `compose` and `rebase` copy
the original transaction's `meta`, so an inverse would inherit the old clock and lose.
`undo` and `redo` in `history.ts` take the new clock as a parameter and stamp the
transaction they produce. History stores transactions as stamped. `invertWith` replays ops
hypothetically to work out what to counter; those replays run at each original
transaction's own clock, otherwise a mark that really won reads as lost and the undo emits
nothing. The existing same-peer counter dominance stays as the tie-break within one clock.

**Probes.** `view-dom` plans an edit by applying a trial transaction (`input.ts`,
`mount.ts`). A trial delete applied at clock `0` can lose and shift every later offset, so
trial transactions are stamped with the engine's next clock.

**Serialization.** A stamp's `clock` is attached only when non-zero, so a document with no
clocks serializes to exactly the bytes it does today. A run's stamp, clock included, takes
part in run coalescing like any other field.

**Old data.** Stamps with no clock read as clock `0`. Existing records load unchanged, name
order still decides among their old stamps, and any new write beats any old stamp. An old
transaction that has an `OrderKey.seq` but no `meta.clock` is still clock `0`: reading it as
`seq` would change how existing records read. The cost is that a writer still running old
code loses every register to any clocked writer; mixed old and new writers on one document
are not supported.

## Constraints

- `@zettel/model` stays free of DOM and Node APIs and invents no clock of its own; the
  clock always arrives on the transaction.
- The convergence properties in `packages/fuzz` must keep passing, and gain a new one:
  a peer whose name sorts lowest, having seen a stamp, overwrites it under every delivery
  order.
- The sum-tree's fast range-delete path must apply the same rule as the slow path.
- Typecheck clean and the full suite green before merge.

## Approaches

1. **Supersession by name.** A write names the stamp it replaces and beats exactly that.
   Julian ruled this the next step on 2026-08-18. Rejected now: with one winner per
   position it is not order-independent (a concurrent third writer gives different results
   depending on arrival order), and the fix is a set of live contenders plus a grow-only
   retired set on every position. It also covers liveness only.
2. **Causal clock (chosen).** One comparator for every register, no new per-position state
   beyond one number, and it matches the ordering the replay store already uses. Concurrent
   writes that never saw each other are still settled by an ordering, which is the one
   objection from the earlier ruling this does not meet; Julian accepted that on 2026-11-25.
3. **Leave name order, keep refusing writes that cannot win.** The current state. Rejected:
   it is the defect.

## Left to the builder

- The exact name and shape of the stamp type and of the third `applyChange` argument.
- How island packages store the clock next to their existing op ids.
- Test layout, and whether the two engines share one small clock helper.
