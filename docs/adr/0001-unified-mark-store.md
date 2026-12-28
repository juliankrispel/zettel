---
status: accepted
---

# ADR-0001: Replace `doc.markOps` with a persistent `MarkStore` on `Doc`

`Doc` replaces its flat `markOps: readonly MarkOp[]` array with a persistent, immutable `marks: MarkStore` advanced directly inside `applyOp`. Previously, keeping `Doc` as a bare `{ store, markOps }` struct forced four independent mark/reading implementations across `model`, `projection`, and `review` (`marks.ts:resolvedMarksMemo`, `reading-index.ts:foldTxn`, `projection/src/mark-index.ts`, and `review/src/attribution.ts`), three module-level `WeakMap`s, the `HintLink`/`takeHints`/`index-carry` pipeline, an `O(|markOps|)` array copy on every mark write, and 6 raw CRDT fold exports leaked on `@zettel/editor`.

## Considered Options

- **Keep `foldTxn(state, txn)` decoupled as a prototype for a general `derive()` primitive** *(explicitly reverses the earlier note in `reading-index.ts`)*: Rejected because it requires shadow-implementing `applyOp`'s refusal and liveness rules (a proven drift hazard), maintains `HintLink` verification plumbing across `model`/`editor-core`/`view-dom`, and cannot index range marks without a `RunStore`.
- **Keep `Doc` as `{ store, markOps }` and advance an index via a hidden `WeakMap<Doc, ...>`**: Rejected because it retains a hidden global side-channel and keeps `O(|markOps|)` flat-array copies on every mark write while pre-beta still allows a clean cut on `Doc`.
- **Persistent `MarkStore` on `Doc` (chosen)**: Partitions marker/island point marks (`O(1)` persistent HAMT alongside marker liveness and live child counts) from range marks (persistent `maxEndAnchor`-augmented interval tree keyed by splice-invariant `RunStore.fullOffsetOf` order), backed by a persistent radix-trie append-only op log (`opsSince(prev)` in `O(log m + delta)`, fenced `ops()` for serialization). Pure text splices reuse `doc.marks` by reference in `O(1)`. Mirrors `RunStore` with a permanent `arrayMarkStore` oracle for 2×2 differential fuzzing.

## Consequences

- Deletes `reading-index.ts`, `index-carry.ts`, `projection/src/mark-index.ts`, `HintLink`/`recordHint`/`takeHints`, and `marks.ts:resolvedMarksMemo`.
- `Reading` shrinks to a stateless plain-data type-narrowing wrapper over `(doc.store, doc.marks)`.
- `RunStore` gains one `O(log n)` read: `fullOffsetOf(id): number | null`, eliminating `follows()` dead-run walks.
- `@zettel/editor` drops 6 raw CRDT fold exports (`resolveAnchor`, `retiredSet`, `isLiveClaim`, `stampCompare`, `Anchor`, `Stamp`) in favor of `winningMarkAt(doc, offset, type)` (retaining `type MarkOp`).
- `whole-record-fence.test.ts` replaces `doc.markOps` with `marks.ops()` so `opsSince(prev)` stays legal inside `projection` while full enumeration stays fenced out of keypress-reachable directories.
