import {
  cellKey, liveRowIds, liveColIds, arrayStore, liveLength as runLiveLength,
  type ChunkId, type Doc, type PositionId, type Run,
} from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { assembleForest, type SegItem } from "./segment.js";
import { buildMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";

export interface Projector {
  project(doc: Doc): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
}

interface CacheEntry {
  readonly version: number;
  readonly fingerprint: string;
  readonly items: readonly SegItem[];
}

const idKey = (p: PositionId): string => `${p.agent}:${p.counter}`;
const valueKey = (v: unknown): string => JSON.stringify(v) ?? "undefined";

// A compact string over every resolved mark op intersecting [chunkLo, chunkHi) —
// offsets rebased to the chunk's own local space so the fingerprint doesn't change
// just because a chunk shifted position (only its OWN mark coverage matters). Two
// calls with the same overlapping mark set produce the same fingerprint; any add,
// remove, or resolved-span change to a mark touching this chunk changes it.
// `op.type` is included alongside `op.id`: sound only under unique ids (two distinct
// mark ops never collide), but a cheap defensive addition so a hypothetical id reuse
// across mark TYPES can't hide a genuine attribute change behind an unchanged tuple.
const fingerprint = (idx: MarkIndex, chunkLo: number, chunkHi: number): string =>
  idx
    .overlap(chunkLo, chunkHi)
    .map((m) => `${idKey(m.op.id)}:${m.op.type}:${m.op.action}:${m.s - chunkLo}-${m.e - chunkLo}:${valueKey(m.op.value)}`)
    .join("|");

const chunkLiveLength = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLiveLength(r), 0);

// Rebuild one chunk's SegItem[] from its runs, resolving attrs via the mark index
// (attrsAt(offset) is defined to equal attributesAt(doc, offset) exactly — Task 5's
// contract) rather than re-walking doc.markOps per character. Mirrors segment.ts's
// per-run item shape so the output slots into assembleForest unchanged.
const buildChunkItems = (runs: readonly Run[], chunkLo: number, idx: MarkIndex): SegItem[] => {
  const items: SegItem[] = [];
  let offset = chunkLo;
  for (const r of runs) {
    if (r.deleted) continue; // tombstone: invisible to projection, no offset advance
    if (r.kind === "marker") {
      const attrs = idx.attrsAt(offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      items.push({ kind: "marker", block: { id: r.id, blockType, parent } });
      offset += 1;
      continue;
    }
    if (r.kind === "inline-object") {
      items.push({ kind: "inline", node: { kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props } });
      offset += 1;
      continue;
    }
    if (r.kind === "island") {
      let slots: Record<string, ProjTree> = {};
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const rowIds = liveRowIds(r), colIds = liveColIds(r);
        grid = rowIds.map((rowId) => colIds.map((colId) => projectPure(r.slots[cellKey(rowId, colId)] ?? { store: arrayStore([]), markOps: [] })));
      } else {
        for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = projectPure(slotDoc);
      }
      items.push({ kind: "inline", node: grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots } });
      offset += 1;
      continue;
    }
    // text: one inline item per character (pre-seam-merge; assembleForest coalesces).
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!;
      const attrs = idx.attrsAt(offset++);
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs } });
    }
  }
  return items;
};

// projector(): a stateful, per-chunk-memoized wrapper around `project` that is
// bit-identical to `project(doc)` after every op. Cache key: chunk id -> {version,
// fingerprint, items}. A chunk is dirty (must be rebuilt) if it's new, its store
// version bumped, or its fingerprint (the resolved marks touching its live range)
// changed — mark ops never bump a chunk's store version (applyOp appends to
// doc.markOps without touching doc.store), so the fingerprint is what catches a
// mark add/remove/move that lands on an otherwise-untouched chunk. No classes —
// a factory closing over a mutable cache, returning a frozen object.
export const projector = (): Projector => {
  let cache = new Map<ChunkId, CacheEntry>();
  let lastRecomputes = 0;

  const project = (doc: Doc): ProjTree => {
    const idx = buildMarkIndex(doc);
    const nextCache = new Map<ChunkId, CacheEntry>();
    const allItems: SegItem[] = [];
    let chunkLo = 0;
    let recomputeCount = 0;

    for (const chunk of doc.store.chunks()) {
      const chunkHi = chunkLo + chunkLiveLength(chunk.runs);
      // CORRECTNESS, not optimization: recompute the fingerprint for EVERY chunk each pass. A mark
      // add/remove only appends to doc.markOps (applyOp never touches doc.store for a mark op), so it
      // changes the resolved attributes over any chunk its interval overlaps WITHOUT bumping that
      // chunk's version. A version-only cache never sees it. Skipping the fingerprint on a
      // version-unchanged chunk therefore serves a stale segment. (Note: the inverse hazard — a delete
      // moving an existing mark's effective boundary into an unedited chunk — is provably unreachable
      // here; see the mark-add regressions in projection-differential.test.ts and their NOTE.)
      const fp = fingerprint(idx, chunkLo, chunkHi);
      const cached = cache.get(chunk.id);
      const dirty = !cached || cached.version !== chunk.version || cached.fingerprint !== fp;

      const items = dirty ? buildChunkItems(chunk.runs, chunkLo, idx) : cached!.items;
      if (dirty) recomputeCount++;

      nextCache.set(chunk.id, { version: chunk.version, fingerprint: fp, items });
      allItems.push(...items);
      chunkLo = chunkHi;
    }

    cache = nextCache; // evicts any chunk id absent from this pass
    lastRecomputes = recomputeCount;
    return assembleForest(allItems);
  };

  return Object.freeze({ project, recomputes: () => lastRecomputes });
};
