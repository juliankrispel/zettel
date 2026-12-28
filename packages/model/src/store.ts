import type { PositionId, Stamp } from "./ids.js";
import type { IslandRun, Run } from "./runs.js";
import type { InsertRef } from "./ops.js";

export type ChunkId = string;
export interface Chunk { readonly id: ChunkId; readonly version: number; readonly runs: readonly Run[]; readonly liveLength: number }

// The physical backend behind a run sequence. IMMUTABLE: applySplice returns a NEW store that
// structurally shares with the old (rider 2). Live-space vs full-space.
export interface RunStore {
  liveLength(): number;                            // LIVE positions
  fullLength(): number;                            // incl. tombstones
  chunks(): Iterable<Chunk>;                       // [rider 1] chunk-level, id + version
  chunk(id: ChunkId): Chunk | undefined;           // direct lookup for changedChunks consumers
  runs(): Iterable<Run>;                          // flat convenience iterate
  // Runs in document order STARTING at the run holding `id` (inclusive), tombstones included.
  // Empty when `id` is unknown. This is the bounded counterpart to `runs()`: sumTree arrives in
  // O(log n) via idIndex, so a caller reading ONE block pays block length, not document length.
  // Reading (reading.ts) is built on this; `runs()` is the unbounded door and is not on Reading.
  runsFrom(id: PositionId): Iterable<Run>;
  // Every LIVE top-level island in document order. SumTree is output-sensitive: it prunes
  // subtrees whose islandCount summary is zero, so an island-free outer doc is O(1) and enters
  // no leaves. ArrayStore remains O(n) by design as the oracle/slot-doc backend.
  liveIslands(): Iterable<IslandRun>;
  positionIdAt(liveOffset: number): PositionId;    // LIVE
  offsetOf(id: PositionId): number | null;         // LIVE, collapse-point for a dead id
  /** Full-space (tombstones included) document-order index of `id`, or null if absent.
   *  Strict total order across all stored positions, splice-order-preserving. O(log n) in SumTree. */
  fullOffsetOf(id: PositionId): number | null;     // FULL
  isDeleted(id: PositionId): boolean;              // FULL
  blockAt(liveOffset: number): PositionId | null;  // nearest preceding marker id (summary-guided; O(n) ok in ArrayStore)
  epoch(): number;                                 // a monotonic edit COUNTER (+1 per applySplice/replaceRun). NOT proof of lineage — a sibling/branch/undo store can share an epoch. Use `lineage`/`prevLineage` to verify true succession.
  // Process-unique identity of THIS store version, and its immediate predecessor's identity.
  // `changedChunks()` is the single-step delta from the predecessor, so it is valid ONLY when
  // consumed by someone whose last store IS that predecessor — verified by
  // `store.prevLineage === lastStore.lineage` (identity), which epoch arithmetic cannot prove.
  // A symbol is not the predecessor store, so this retains no history.
  readonly lineage: symbol;
  readonly prevLineage: symbol | undefined;
  changedChunks(): readonly ChunkId[];             // chunk ids whose runs changed vs the IMMEDIATE predecessor store ([] on base / no-op)
  removedChunks(): readonly ChunkId[];             // chunk ids the IMMEDIATE predecessor store held and this one does not ([] on base / no-op); same contract as changedChunks
  // Liveness is a convergent LWW register. `deleteIds`/`reviveIds` write
  // it (dead / live respectively); `livenessId` is the op's LWW identity, REQUIRED
  // whenever either id-list is non-empty (absent only for a pure insert). `livenessId` is a
  // stamp (it carries the transaction's clock), and a write wins a position only when it
  // strictly outranks that position's current one by `stampCompare`: clock first, then name.
  applySplice(deleteIds: readonly PositionId[], reviveIds: readonly PositionId[], livenessId: Stamp | undefined, after: InsertRef, content: readonly Run[]): RunStore;
  // IN-PLACE content replacement of the single-position run (marker/island/inline-object)
  // identified by `id` — same position, same id, NOT an insert/delete. Path-copies only the
  // leaf/chunk holding it (see sumtree.ts). Throws if `id` isn't found, if the run at `id` is
  // a text run (multi-position; unsupported by this method), if `newRun` doesn't occupy
  // exactly one position, or if `newRun`'s own id doesn't equal `id`.
  replaceRun(id: PositionId, newRun: Run): RunStore;
}
