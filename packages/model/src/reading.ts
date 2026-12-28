import { blockContent } from "./block-reading.js";
import type { Doc } from "./doc.js";
import { serializePositionId, type PositionId } from "./ids.js";
import type { BlockInfo } from "./mark-store.js";

export type { BlockInfo };

// THE READING INTERFACE. Keypress-reachable layers receive a `Reading`, not a `Doc`.
//
// `Reading` structurally lacks `store.runs()`, `store.chunks()`, and `marks.ops()`, and exposes
// no path back to the `Doc` it wraps. Every value returned is plain frozen data (ids, offsets,
// strings, small structs). Because `Doc` owns a persistent `MarkStore`, `readingOf(doc)` is a
// stateless O(1) wrapper with no memo, no hint chain, and no fallback recompute path.

export interface BlockSpan {
  readonly key: string;
  readonly structuralType: string;
  readonly effectiveType: string;
  readonly text: string;
  readonly contentStart: number;
}

export interface TopLevelIsland {
  readonly id: PositionId;
  readonly islandType: string;
}

export interface IslandReading {
  /** Every LIVE top-level island in document order. Output-sensitive on SumTree (O(1) when none). */
  topLevelIslands(): readonly TopLevelIsland[];
}

export interface Reading extends IslandReading {
  /** Nearest STRICTLY PRECEDING live block marker for a caret offset. O(log n). */
  blockAt(offset: number): PositionId | null;
  /** One live block by marker id. O(block length) via `runsFrom` + O(1) HAMT `marks.block`. */
  blockSpan(markerId: PositionId): BlockSpan | null;
  /** One live block for a caret offset. O(log n + block length). */
  blockSpanAt(offset: number): BlockSpan | null;
  /** Mark-resolved type, parent, and live offset of one live marker. O(log n) + O(1) HAMT. */
  blockInfo(markerId: PositionId): BlockInfo | null;
  /** Whether `parentId` is a live marker with at least one live effective child block. O(1) HAMT. */
  hasChildren(parentId: PositionId): boolean;
}

const topLevelIslandsIn = (doc: Doc): readonly TopLevelIsland[] => Object.freeze(
  Array.from(doc.store.liveIslands(), (r) => Object.freeze({
    id: Object.freeze({ peer: r.id.peer, counter: r.id.counter }),
    islandType: r.islandType,
  })),
);

export const islandReadingOf = (doc: Doc): IslandReading => Object.freeze({
  topLevelIslands: () => topLevelIslandsIn(doc),
});

const spanFrom = (doc: Doc, markerId: PositionId): BlockSpan | null => {
  const info = doc.marks.block(doc.store, markerId);
  if (info === null) return null;
  const content = blockContent(doc, markerId);
  if (content === null) return null;
  return Object.freeze({
    key: serializePositionId(markerId),
    structuralType: content.type,
    effectiveType: info.type,
    text: content.text,
    contentStart: info.off + 1,
  });
};

export const readingOf = (doc: Doc): Reading => Object.freeze({
  blockAt: (offset: number) => doc.store.blockAt(offset),
  blockSpan: (markerId: PositionId) => spanFrom(doc, markerId),
  blockSpanAt: (offset: number) => {
    const markerId = doc.store.blockAt(offset);
    return markerId === null ? null : spanFrom(doc, markerId);
  },
  blockInfo: (markerId: PositionId) => doc.marks.block(doc.store, markerId),
  hasChildren: (parentId: PositionId) => doc.marks.hasChildren(doc.store, parentId),
  topLevelIslands: () => topLevelIslandsIn(doc),
});
