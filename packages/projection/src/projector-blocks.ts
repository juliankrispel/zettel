import { pidEquals, type ChunkId, type Doc, type PositionId, type Schema } from "@zettel/model";
import type { InlineNode } from "./tree.js";
import { IMPLICIT, key as blockKey, mergeInline, type AssembledBlock, type RawBlock } from "./segment.js";
import type { ChunkDelta } from "./projector-chunks.js";
import { phaseAdd, phaseStart, reportProjectorFallback } from "./projector-phases.js";

interface Provenance {
  readonly chunkId: ChunkId;
  readonly kind: "leading" | "piece";
  readonly pieceIdx: number;
}

interface BlockAgg {
  readonly key: string;
  readonly block: RawBlock;
  readonly parts: (readonly InlineNode[])[];
  readonly prov: Provenance[];
  dirty: boolean;
}

export interface BlockAssembly {
  readonly assembled: readonly AssembledBlock[];
  readonly blockCache: ReadonlyMap<string, AssembledBlock>;
  readonly dirtyBlockKeys: ReadonlySet<string>;
  readonly addedKeys: ReadonlySet<string>;
  readonly removedKeys: ReadonlyMap<string, PositionId>;
  readonly structureDirty: boolean;
  readonly blockRecomputes: number;
  readonly offsetOfBlock: (id: PositionId) => number;
}

export interface BlockStage {
  assemble(doc: Doc, delta: ChunkDelta): BlockAssembly;
  markerChunkOf(key: string): ChunkId | undefined;
  assembledBlocks(): readonly AssembledBlock[];
  reset(): void;
}

/** Stage 3 of incremental projection: maintains the ordered `AssembledBlock[]` sequence,
 *  per-block reference-stable cache, chunk-to-block index, and per-block chunk provenance.
 *  Boundary-preserving edits patch `assembledCache` in place in O(dirty blocks) with no
 *  O(blocks) array copy; boundary-moving edits re-walk only the changed region. */
export const createBlockStage = (schema: Schema): BlockStage => {
  let blockCache = new Map<string, AssembledBlock>();
  let assembledCache: AssembledBlock[] = [];
  let blocksOfChunk = new Map<ChunkId, string[]>();
  let provenanceOfBlock = new Map<string, Provenance[]>();

  const reset = (): void => {
    blockCache = new Map();
    assembledCache = [];
    blocksOfChunk = new Map();
    provenanceOfBlock = new Map();
  };

  const markerChunkOf = (k: string): ChunkId | undefined =>
    provenanceOfBlock.get(k)?.find((p) => p.kind === "piece")?.chunkId;

  const assemble = (doc: Doc, delta: ChunkDelta): BlockAssembly => {
    const t0Pass3 = phaseStart();
    const { dirty, dirtyChunks, goneChunks, shapeMoved, resetReason, cache } = delta;
    const structureDirtyReason: string | null = resetReason ?? (assembledCache.length === 0 ? "cold-start" : null);
    const structureDirty = structureDirtyReason !== null;
    if (structureDirtyReason !== null) reportProjectorFallback(structureDirtyReason);

    let dirtyBlockKeys = new Set<string>();
    const addedKeys = new Set<string>();
    const removedKeys = new Map<string, PositionId>();
    let blockRecomputes = 0;

    const offsetOfBlock = (id: PositionId): number => {
      if (pidEquals(id, IMPLICIT)) return -1;
      const o = doc.store.offsetOf(id);
      if (o === null) throw new Error(`projector: block ${blockKey(id)} has no position in the store`);
      return o;
    };

    const lowerBound = (blocks: readonly AssembledBlock[], o: number): number => {
      let lo = 0, hi = blocks.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsetOfBlock(blocks[mid]!.id) < o) lo = mid + 1; else hi = mid;
      }
      return lo;
    };

    const indicesOf = (blocks: readonly AssembledBlock[], keys: ReadonlySet<string>): Set<number> => {
      const out = new Set<number>();
      if (keys.size * 16 > blocks.length) {
        blocks.forEach((b, i) => { if (keys.has(blockKey(b.id))) out.add(i); });
      } else {
        for (const key of keys) {
          const id = blockCache.get(key)!.id;
          let i = lowerBound(blocks, offsetOfBlock(id));
          while (i < blocks.length && blockKey(blocks[i]!.id) !== key) i++;
          out.add(i);
        }
      }
      if (out.size !== keys.size || out.has(blocks.length)) {
        throw new Error("projector: a block is missing from last pass's sequence");
      }
      return out;
    };

    const runRegion = (): AssembledBlock[] => {
      const gone = new Set(goneChunks);
      const replaced = new Set<string>();
      for (const id of dirty) for (const k of blocksOfChunk.get(id) ?? []) replaced.add(k);
      for (const id of gone) for (const k of blocksOfChunk.get(id) ?? []) replaced.add(k);
      for (const c of dirtyChunks) {
        const s = cache.get(c.id)!.segments;
        if (s.leading.length === 0 && s.pieces.length > 0 && (blocksOfChunk.get(c.id)?.length ?? 0) > 0) continue;
        const k = blockKey(doc.store.blockAt(c.lo) ?? IMPLICIT);
        if (blockCache.has(k)) replaced.add(k);
      }
      const only = assembledCache.length === 1 ? blockKey(assembledCache[0]!.id) : undefined;
      if (only !== undefined && provenanceOfBlock.get(only)?.length === 0) replaced.add(only);

      type Seg = { readonly chunkId: ChunkId; readonly lo: number; readonly hi: number; readonly idx: number; readonly first: number; readonly last: number };
      const segOf = (chunkId: ChunkId, lo: number, hi: number, idx: number): Seg => {
        const s = cache.get(chunkId)!.segments;
        return { chunkId, lo, hi, idx, first: s.leading.length > 0 ? -1 : 0, last: s.pieces.length - 1 };
      };
      const segs: Seg[] = [];
      for (const c of dirtyChunks) {
        const s = cache.get(c.id)!.segments;
        if (s.leading.length > 0) segs.push(segOf(c.id, c.lo, c.hi, -1));
        for (let i = 0; i < s.pieces.length; i++) segs.push(segOf(c.id, c.lo, c.hi, i));
      }
      const placed = new Map<ChunkId, { lo: number; hi: number }>();
      for (const k of replaced) {
        for (const p of provenanceOfBlock.get(k) ?? []) {
          if (dirty.has(p.chunkId) || gone.has(p.chunkId)) continue;
          let at = placed.get(p.chunkId);
          if (at === undefined) {
            const chunk = doc.store.chunk(p.chunkId);
            const first = chunk?.runs[0];
            const lo = first && doc.store.offsetOf(first.kind === "text" ? first.startId : first.id);
            if (!chunk || lo === undefined || lo === null) throw new Error(`projector: chunk ${p.chunkId} has no position in the store`);
            at = { lo, hi: lo + chunk.liveLength };
            placed.set(p.chunkId, at);
          }
          segs.push(segOf(p.chunkId, at.lo, at.hi, p.pieceIdx));
        }
      }
      segs.sort((a, b) => a.lo - b.lo || a.idx - b.idx);

      const walked: BlockAgg[] = [];
      const groups: number[] = [];
      let current: BlockAgg | null = null;
      let prev: Seg | undefined;
      for (const s of segs) {
        const contiguous = prev !== undefined && (prev.chunkId === s.chunkId
          ? s.idx === prev.idx + 1
          : prev.idx === prev.last && s.idx === s.first && s.lo === prev.hi);
        if (!contiguous) { current = null; groups.push(walked.length); }
        const entry = cache.get(s.chunkId)!;
        const chunkDirty = dirty.has(s.chunkId);
        if (s.idx === -1) {
          if (current === null) {
            if (s.lo !== 0) throw new Error(`projector: the changed region opens inside a block (chunk ${s.chunkId})`);
            current = { key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: schema.textBlock, parent: undefined }, parts: [], prov: [], dirty: false };
            walked.push(current);
          }
          current.parts.push(entry.segments.leading);
          current.prov.push({ chunkId: s.chunkId, kind: "leading", pieceIdx: -1 });
          if (chunkDirty) current.dirty = true;
        } else {
          const piece = entry.segments.pieces[s.idx]!;
          current = { key: blockKey(piece.block.id), block: piece.block, parts: [piece.inline], prov: [{ chunkId: s.chunkId, kind: "piece", pieceIdx: s.idx }], dirty: chunkDirty };
          walked.push(current);
        }
        prev = s;
      }
      if (walked.length === 0 && replaced.size === assembledCache.length) {
        groups.push(0);
        walked.push({ key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: schema.textBlock, parent: undefined }, parts: [], prov: [], dirty: true });
      }

      const sameProv = (a: readonly Provenance[] | undefined, b: readonly Provenance[]): boolean =>
        a !== undefined && a.length === b.length && a.every((p, i) => p.chunkId === b[i]!.chunkId && p.kind === b[i]!.kind && p.pieceIdx === b[i]!.pieceIdx);
      const made = walked.map((agg) => {
        const cached = blockCache.get(agg.key);
        if (cached === undefined) addedKeys.add(agg.key);
        else if (!agg.dirty && sameProv(provenanceOfBlock.get(agg.key), agg.prov)) return cached;
        blockRecomputes++;
        dirtyBlockKeys.add(agg.key);
        const flat: InlineNode[] = ([] as InlineNode[]).concat(...agg.parts);
        return Object.freeze({
          id: agg.block.id,
          blockType: agg.block.blockType,
          parent: agg.block.parent,
          ...(agg.block.attrs === undefined ? {} : { attrs: agg.block.attrs }),
          inline: mergeInline(flat),
        }) as AssembledBlock;
      });
      const walkedKeys = new Set(walked.map((agg) => agg.key));
      for (const k of replaced) if (!walkedKeys.has(k)) removedKeys.set(k, blockCache.get(k)!.id);

      const old = assembledCache;
      const drop = indicesOf(old, replaced);
      const at = groups.map((g) => (old.length === 0 ? 0 : lowerBound(old, offsetOfBlock(walked[g]!.block.id))));
      const assembled: AssembledBlock[] = [];
      let g = 0;
      for (let i = 0; i <= old.length; i++) {
        for (; g < groups.length && at[g] === i; g++) {
          const end = g + 1 < groups.length ? groups[g + 1]! : walked.length;
          for (let j = groups[g]!; j < end; j++) assembled.push(made[j]!);
        }
        if (i < old.length && !drop.has(i)) assembled.push(old[i]!);
      }

      for (const k of removedKeys.keys()) { blockCache.delete(k); provenanceOfBlock.delete(k); }
      for (const id of gone) blocksOfChunk.delete(id);
      for (const c of dirtyChunks) blocksOfChunk.set(c.id, []);
      walked.forEach((agg, i) => {
        blockCache.set(agg.key, made[i]!);
        provenanceOfBlock.set(agg.key, agg.prov);
        for (const p of agg.prov) {
          const list = blocksOfChunk.get(p.chunkId)!;
          if (dirty.has(p.chunkId)) list.push(agg.key);
          else if (p.kind === "leading") list[0] = agg.key;
        }
      });
      assembledCache = assembled;
      return assembled;
    };

    // Boundary-preserving fast path: O(dirty blocks). Patches `assembledCache` in place (external
    // readers only receive copies via `assembledBlocks()`), eliminating the O(blocks) slice copy.
    const runFastPath = (): AssembledBlock[] => {
      dirtyBlockKeys = new Set<string>();
      for (const id of dirty) for (const k of blocksOfChunk.get(id) ?? []) dirtyBlockKeys.add(k);
      if (dirtyBlockKeys.size === 0) return assembledCache;
      for (const key of dirtyBlockKeys) {
        const prov = provenanceOfBlock.get(key)!;
        const flat: InlineNode[] = [];
        for (const p of prov) {
          const seg = cache.get(p.chunkId)!.segments;
          const part = p.kind === "leading" ? seg.leading : seg.pieces[p.pieceIdx]!.inline;
          for (const n of part) flat.push(n);
        }
        const start = prov.find((p) => p.kind === "piece");
        const rb: RawBlock = start
          ? cache.get(start.chunkId)!.segments.pieces[start.pieceIdx]!.block
          : { id: IMPLICIT, blockType: schema.textBlock, parent: undefined };
        const ab = Object.freeze({
          id: rb.id,
          blockType: rb.blockType,
          parent: rb.parent,
          ...(rb.attrs === undefined ? {} : { attrs: rb.attrs }),
          inline: mergeInline(flat),
        }) as AssembledBlock;
        blockCache.set(key, ab);
        blockRecomputes++;
      }
      for (const i of indicesOf(assembledCache, dirtyBlockKeys)) {
        assembledCache[i] = blockCache.get(blockKey(assembledCache[i]!.id))!;
      }
      return assembledCache;
    };

    const assembled = structureDirty || shapeMoved ? runRegion() : runFastPath();
    phaseAdd("pass3_blocks", t0Pass3);
    return {
      assembled,
      blockCache,
      dirtyBlockKeys,
      addedKeys,
      removedKeys,
      structureDirty,
      blockRecomputes,
      offsetOfBlock,
    };
  };

  return {
    assemble,
    markerChunkOf,
    assembledBlocks: () => assembledCache.slice(),
    reset,
  };
};
