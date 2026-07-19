import type { PositionId } from "./ids.js";
import type { Run } from "./runs.js";
import type { InsertRef } from "./ops.js";

export type ChunkId = string;
export interface Chunk { readonly id: ChunkId; readonly version: number; readonly runs: readonly Run[] }

// The physical backend behind a run sequence. IMMUTABLE: applySplice returns a NEW store that
// structurally shares with the old (rider 2). Live-space vs full-space per ADR 006.
export interface RunStore {
  liveLength(): number;                            // LIVE positions
  fullLength(): number;                            // incl. tombstones
  chunks(): Iterable<Chunk>;                       // [rider 1] chunk-level, id + version
  runs(): Iterable<Run>;                          // flat convenience iterate
  positionIdAt(liveOffset: number): PositionId;    // LIVE
  offsetOf(id: PositionId): number | null;         // LIVE, collapse-point for a dead id
  isDeleted(id: PositionId): boolean;              // FULL
  blockAt(liveOffset: number): PositionId | null;  // nearest preceding marker id (summary-guided; O(n) ok in ArrayStore)
  applySplice(deleteIds: readonly PositionId[], after: InsertRef, content: readonly Run[]): RunStore;
}
