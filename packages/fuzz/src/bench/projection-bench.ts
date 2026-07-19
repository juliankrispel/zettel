// M2 projection benchmark — DIAGNOSTIC / PROFILING ONLY (not an optimization).
//
// Measures per-keystroke `projector().project(doc)` latency on a SumTree-backed
// doc at realistic scale (N = 100_000 and 1_000_000 live positions), with a
// per-phase breakdown of where the time goes: the mark index (Task 9: an
// incremental sync, not a rebuild), the delta-driven dirty-detection pass
// (splice-dirty version diff + mark-dirty new-op overlap), dirty-chunk SegItem
// rebuild, and assembleForest.
//
// The phase breakdown is measured by a SEPARATE, hand-instrumented copy of the
// projector algorithm (`profiledProjector` below) rather than by touching
// packages/projection/src/projector.ts — production code is untouched. The
// duplicate is a faithful line-for-line mirror of projector.ts's project() (same
// imports: createIncrementalMarkIndex, resolveAnchor, assembleForest, the same
// delta-dirty logic and buildChunkItems body — kept in sync as of Task 9's
// incremental-mark-index rewrite, which replaced the old per-call buildMarkIndex
// rebuild with a stateful index synced via mark-append + a splice re-resolve),
// just wrapped with performance.now() calls per phase. Two independent passes are
// run over the SAME op sequence: an UNINSTRUMENTED pass with the real
// `projector()` (clean p50/p95/p99 numbers, no instrumentation overhead) and an
// instrumented pass with `profiledProjector()` (the phase breakdown). Both start
// from the same base doc and replay the identical Op[] (ops are pure functions of
// doc content), so the two passes see bit-identical doc evolutions.
//
// Run: `pnpm bench:projection` (node --expose-gc --max-old-space-size, see
// package.json — 1M needs headroom: doc + markOps + two independent doc
// timelines (real-projector pass, profiled pass) + per-chunk memo caches).

import {
  sumTree, arrayStore, pid, text, marker, addMark, removeMark, turnInto, spliceAt, applyOp, resolveAnchor,
  liveLength as runLiveLength, tableIsland, cellKey,
  type Run, type Doc, type Op, type PositionId, type ChunkId,
} from "@zettel/model";
import { projector } from "@zettel/projection";
import { createIncrementalMarkIndex, type IncrementalMarkIndex, type MarkIndex } from "@zettel/projection/src/mark-index.js";
import { IMPLICIT, key as blockKey, buildForest, mergeInline, type AssembledBlock, type RawBlock, type SegItem } from "@zettel/projection/src/segment.js";
import type { InlineNode } from "@zettel/projection/src/tree.js";

// ── deterministic PRNG (mulberry32) — same generator as store-bench.ts ───────
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

let sink = 0; // prevent dead-code elimination of measured results

// ── fixture builder: N live positions, realistic mark density ────────────────
// A block "paragraph" marker every ~100 positions (real Run, part of doc.store —
// this is what makes chunk count and buildChunkItems' marker-branch realistic).
const MARKER_EVERY = 100;
const buildBaseRuns = (n: number): { runs: Run[]; markerIds: PositionId[] } => {
  const runs: Run[] = [];
  const markerIds: PositionId[] = [];
  let counter = 0;
  let live = 0;
  while (live < n) {
    const chunk = Math.min(MARKER_EVERY - 1, n - live);
    runs.push(text(pid("base", counter), "x".repeat(chunk)));
    counter += chunk;
    live += chunk;
    if (live < n) {
      const id = pid("base", counter);
      runs.push(marker(id, "paragraph"));
      markerIds.push(id);
      counter += 1;
      live += 1;
    }
  }
  return { runs, markerIds };
};

// ~5% boundary density, three OVERLAPPING mark types (bold/italic/link
// co-occurring): each type gets its own ~60-position-wide spans, offset by 20
// positions per type so bold/italic/link spans straddle each other's
// boundaries — real documents have exactly this kind of layered, overlapping
// mark coverage (bold-inside-a-link, italic-inside-bold, etc), which is what
// makes MarkIndex.overlap()'s per-chunk filter over doc.markOps expensive.
const MARK_TYPES = ["bold", "italic", "link"] as const;
const MARK_SPAN = 60;
const buildMarkOps = (baseDoc: Doc, n: number): Op[] => {
  const ops: Op[] = [];
  let mc = 0;
  for (let t = 0; t < MARK_TYPES.length; t++) {
    const type = MARK_TYPES[t]!;
    const offset0 = t * 20;
    for (let start = offset0; start < n; start += MARK_SPAN) {
      const end = Math.min(start + MARK_SPAN, n);
      if (end <= start) continue;
      const id = pid(`mk${type}`, mc++);
      ops.push(addMark(baseDoc, start, end, type, id, true));
    }
  }
  return ops;
};

// ── keystroke op generation (pure: reads `d`, never mutates it) ─────────────
// One of: insert 1 char / delete 1 char / toggle a bold mark / turnInto a
// random marker — at a random live offset. Returns an Op; the caller applies
// it via applyOp. Marker ids are drawn from the ids recorded at doc build
// time; a handful of retries skip over any that a prior delete tombstoned.
const CHARS = "abcdefghijklmnopqrstuvwxyz";

const pickLiveMarker = (d: Doc, markerIds: readonly PositionId[], rnd: () => number): PositionId | null => {
  for (let tries = 0; tries < 8; tries++) {
    const id = markerIds[Math.floor(rnd() * markerIds.length)]!;
    if (d.store.offsetOf(id) !== null && !d.store.isDeleted(id)) return id;
  }
  return null;
};

type OpKind = "insert" | "delete" | "toggleMark" | "turnInto";
const KIND_LABELS: readonly OpKind[] = ["insert", "delete", "toggleMark", "turnInto"];

// Occasional front-of-doc edit (insert@0 / delete@0) — the ADR 009 tail. SumTree's
// rebuild-first `buildTree` matches leaves to the previous version POSITIONALLY, so
// a front-insert shifts every leaf boundary and bumps EVERY chunk's version (measured:
// insert@0 dirties 24/24 chunks). Real editing does this occasionally (Home + type,
// backspace at the start of a doc) — not the common case, but not never. Kept a small
// but nonzero fraction so its cost shows up honestly rather than being averaged away
// by uniform-random offsets (which would put it at ~1-in-N and never surface).
const FRONT_EDIT_PROB = 0.02;
// Occasional wide-range mark toggle (e.g. "select 5000 chars, bold") — legitimately
// O(range): it dirties every chunk it overlaps, which is the CORRECT cost for an edit
// touching that many positions (see docs/m2-incremental-redesign.md, "What stays
// O(range) — and that's correct"). Reported separately below, not hidden in p50/p95.
const WIDE_TOGGLE_PROB = 0.03;

interface Keystroke { readonly op: Op; readonly kind: OpKind; readonly front: boolean; readonly wide: boolean }

const genKeystroke = (
  d: Doc, rnd: () => number, i: number, markerIds: readonly PositionId[],
): Keystroke => {
  const live = d.store.liveLength();

  if (rnd() < FRONT_EDIT_PROB) {
    if (live > 0 && rnd() < 0.5) return { op: spliceAt(d, 0, 1), kind: "delete", front: true, wide: false };
    const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
    return { op: spliceAt(d, 0, 0, [text(pid(`front${i}`, 0), ch)]), kind: "insert", front: true, wide: false };
  }

  const roll = Math.floor(rnd() * 4);
  const kind = KIND_LABELS[roll]!;

  if (kind === "insert") {
    const off = Math.floor(rnd() * (live + 1));
    const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
    return { op: spliceAt(d, off, 0, [text(pid(`ins${i}`, 0), ch)]), kind, front: false, wide: false };
  }
  if (kind === "delete" && live > 0) {
    const off = Math.floor(rnd() * live);
    return { op: spliceAt(d, off, 1), kind, front: false, wide: false };
  }
  if (kind === "toggleMark") {
    // Mostly selection-sized (1-5 positions — the realistic keystroke path);
    // occasionally a wide range (the inherent, correctly-O(range) tail).
    const wide = rnd() < WIDE_TOGGLE_PROB;
    const off = Math.floor(rnd() * live);
    const rangeLen = wide
      ? Math.min(live, 200 + Math.floor(rnd() * 4000))
      : 1 + Math.floor(rnd() * 5);
    const from = Math.min(off, Math.max(0, live - 1));
    const to = Math.min(from + rangeLen, live);
    const id = pid(`toggle${i}`, 0);
    const op = i % 2 === 0 ? addMark(d, from, to, "bold", id, true) : removeMark(d, from, to, "bold", id);
    return { op, kind, front: false, wide };
  }
  if (kind === "turnInto") {
    const markerId = pickLiveMarker(d, markerIds, rnd);
    if (markerId) {
      const blockType = i % 2 === 0 ? "heading" : "paragraph";
      return { op: turnInto(d, markerId, blockType, pid(`turn${i}`, 0)), kind, front: false, wide: false };
    }
  }
  // fallback (live===0 for delete, or no live marker found for turnInto): insert
  const off = Math.floor(rnd() * (live + 1));
  const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
  return { op: spliceAt(d, off, 0, [text(pid(`fallback${i}`, 0), ch)]), kind: "insert", front: false, wide: false };
};

// ── phase-instrumented projector (bench-only duplicate of projector.ts) ─────
const chunkLiveLength = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLiveLength(r), 0);

// Mirrors projector.ts's buildChunkItems exactly (marker / inline-object /
// island / text branches) so the "rebuild" phase timing reflects the real cost.
const buildChunkItems = (runs: readonly Run[], chunkLo: number, idx: MarkIndex): SegItem[] => {
  const items: SegItem[] = [];
  let offset = chunkLo;
  for (const r of runs) {
    if (r.deleted) continue;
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
      // Not exercised by this bench's fixtures (no islands generated) — kept
      // for fidelity with projector.ts's buildChunkItems, but real islands
      // would need project()/segment.ts imports we deliberately skip here.
      offset += 1;
      continue;
    }
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!;
      const attrs = idx.attrsAt(offset++);
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs } });
    }
  }
  return items;
};

interface PhaseTimes {
  readonly markIndexMs: number;
  readonly dirtyDetectMs: number; // splice-dirty version diff + mark-dirty new-op resolve/overlap (replaces the old fingerprint pass)
  readonly rebuildMs: number;
  readonly assembleMs: number; // Task 10: block-incremental assembly (was: full assembleForest every call)
  readonly totalMs: number;
  readonly recomputes: number;
  readonly blockRecomputes: number;
}

// Mirrors projector.ts's Task 10 per-chunk local block decomposition: `leading` is
// this chunk's inline before its first local marker (continues whatever block was
// open before this chunk); `pieces` is one entry per local marker, each starting a
// new block.
interface ChunkSegments {
  readonly leading: readonly InlineNode[];
  readonly pieces: readonly { readonly block: RawBlock; readonly inline: readonly InlineNode[] }[];
}
const segmentChunkItems = (items: readonly SegItem[]): ChunkSegments => {
  const leading: InlineNode[] = [];
  const pieces: { block: RawBlock; inline: InlineNode[] }[] = [];
  let current: InlineNode[] | null = null;
  for (const item of items) {
    if (item.kind === "marker") {
      const inline: InlineNode[] = [];
      pieces.push({ block: item.block, inline });
      current = inline;
      continue;
    }
    (current ?? leading).push(item.node);
  }
  return { leading, pieces };
};

interface CacheEntry { readonly version: number; readonly items: readonly SegItem[]; readonly segments: ChunkSegments }
interface BlockCacheEntry { readonly inline: readonly InlineNode[] }

// Mirrors projector.ts's Task 8 review binary-search bound on mark-dirty overlap.
const firstChunkIndexAfter = (chunks: readonly { readonly hi: number }[], s: number): number => {
  let lo = 0, hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chunks[mid]!.hi > s) hi = mid; else lo = mid + 1;
  }
  return lo;
};

// Mirrors projector.ts's Task 8 delta-driven dirtying (dirty = splice-dirty
// version diff UNION mark-dirty new-op overlap, no per-chunk fingerprint) PLUS
// Task 9's incremental mark index: the index is built ONCE (first call) and
// `sync`ed thereafter — mark-append (resolve the new ops' anchors) + a splice
// re-resolve bounded below by `splicedFrom` (the live-offset `lo` of the first
// splice-dirty chunk) — instead of a full `buildMarkIndex` rebuild every call.
// `markIndexMs` now times that sync, not a rebuild — PLUS Task 10's
// block-incremental assembly: `assembleMs` now times re-assembling only DIRTY
// blocks (concat + `mergeInline` seam-merge of their contributing chunks' cached
// inline) and rebuilding the forest over the (cheap, O(blocks)) block list,
// instead of a full `assembleForest` over every position in the document.
const profiledProjector = (): { project(doc: Doc): PhaseTimes } => {
  let cache = new Map<ChunkId, CacheEntry>();
  let blockCache = new Map<string, BlockCacheEntry>();
  let prevMarkOpCount = 0;
  let markIndex: IncrementalMarkIndex | null = null;

  const project = (doc: Doc): PhaseTimes => {
    const td0 = performance.now();

    const chunks: { id: ChunkId; runs: readonly Run[]; version: number; lo: number; hi: number }[] = [];
    let lo = 0;
    for (const chunk of doc.store.chunks()) {
      const hi = lo + chunkLiveLength(chunk.runs);
      chunks.push({ id: chunk.id, runs: chunk.runs, version: chunk.version, lo, hi });
      lo = hi;
    }

    const spliceDirty = new Set<ChunkId>();
    for (const c of chunks) {
      const cached = cache.get(c.id);
      if (!cached || cached.version !== c.version) spliceDirty.add(c.id);
    }
    const dirty = new Set<ChunkId>(spliceDirty);

    const newOps = doc.markOps.slice(prevMarkOpCount);
    for (const op of newOps) {
      const s = resolveAnchor(doc, op.start);
      const e = resolveAnchor(doc, op.end);
      let i = firstChunkIndexAfter(chunks, s);
      while (i < chunks.length && chunks[i]!.lo < e) {
        dirty.add(chunks[i]!.id);
        i++;
      }
    }
    const dirtyDetectMs = performance.now() - td0;

    const tm0 = performance.now();
    if (markIndex === null) {
      markIndex = createIncrementalMarkIndex(doc);
    } else {
      let splicedFrom: number | null = null;
      for (const c of chunks) {
        if (spliceDirty.has(c.id)) { splicedFrom = c.lo; break; }
      }
      markIndex.sync(doc, { newOps, splicedFrom });
    }
    const idx: MarkIndex = markIndex;
    const markIndexMs = performance.now() - tm0;

    const nextCache = new Map<ChunkId, CacheEntry>();
    let recomputeCount = 0;
    let rebuildMs = 0;

    for (const c of chunks) {
      const isDirty = dirty.has(c.id);
      if (isDirty) {
        const tr = performance.now();
        const items = buildChunkItems(c.runs, c.lo, idx);
        const segments = segmentChunkItems(items);
        rebuildMs += performance.now() - tr;
        nextCache.set(c.id, { version: c.version, items, segments });
        recomputeCount++;
      } else {
        nextCache.set(c.id, cache.get(c.id)!);
      }
    }

    cache = nextCache;
    prevMarkOpCount = doc.markOps.length;

    const ta = performance.now();
    interface BlockAgg { readonly key: string; readonly block: RawBlock; readonly parts: (readonly InlineNode[])[]; dirty: boolean }
    const blocksOrder: BlockAgg[] = [];
    let curBlock: BlockAgg | null = null;
    const openImplicit = (): BlockAgg => {
      if (curBlock) return curBlock;
      const agg: BlockAgg = { key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: "paragraph", parent: undefined }, parts: [], dirty: false };
      blocksOrder.push(agg);
      curBlock = agg;
      return agg;
    };
    for (const c of chunks) {
      const entry = cache.get(c.id)!;
      const isChunkDirty = dirty.has(c.id);
      if (entry.segments.leading.length > 0) {
        const agg = openImplicit();
        agg.parts.push(entry.segments.leading);
        if (isChunkDirty) agg.dirty = true;
      } else if (isChunkDirty && curBlock) {
        curBlock.dirty = true;
      }
      for (const piece of entry.segments.pieces) {
        const agg: BlockAgg = { key: blockKey(piece.block.id), block: piece.block, parts: [piece.inline], dirty: isChunkDirty };
        blocksOrder.push(agg);
        curBlock = agg;
      }
    }
    if (blocksOrder.length === 0) {
      blocksOrder.push({ key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: "paragraph", parent: undefined }, parts: [], dirty: true });
    }

    const nextBlockCache = new Map<string, BlockCacheEntry>();
    let blockRecomputeCount = 0;
    const assembled: AssembledBlock[] = blocksOrder.map((agg) => {
      if (!agg.dirty) {
        const cached = blockCache.get(agg.key);
        if (cached) {
          nextBlockCache.set(agg.key, cached);
          return { id: agg.block.id, blockType: agg.block.blockType, parent: agg.block.parent, inline: cached.inline };
        }
      }
      blockRecomputeCount++;
      const flat: InlineNode[] = ([] as InlineNode[]).concat(...agg.parts);
      const inline = mergeInline(flat);
      nextBlockCache.set(agg.key, { inline });
      return { id: agg.block.id, blockType: agg.block.blockType, parent: agg.block.parent, inline };
    });
    blockCache = nextBlockCache;

    const tree = buildForest(assembled);
    const assembleMs = performance.now() - ta;
    sink += tree.children.length; // observe result, avoid DCE

    return {
      markIndexMs, dirtyDetectMs, rebuildMs, assembleMs,
      totalMs: markIndexMs + dirtyDetectMs + rebuildMs + assembleMs,
      recomputes: recomputeCount,
      blockRecomputes: blockRecomputeCount,
    };
  };

  return { project };
};

// ── stats helpers ─────────────────────────────────────────────────────────────
const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
};
const mean = (xs: readonly number[]): number => xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
const msFmt = (ms: number): string => Number.isNaN(ms) ? "n/a" : `${ms.toFixed(4)} ms`;
const pctFmt = (frac: number): string => `${(frac * 100).toFixed(1)}%`;

// A named subset of keystrokes (e.g. "front-of-doc edits", "wide mark toggles") with
// its own latency/recompute stats, broken out so a tail isn't averaged away or hidden
// inside the overall p50/p95/p99 — see docs/m2-incremental-redesign.md.
interface CategoryStats {
  readonly count: number;
  readonly meanMs: number;
  readonly maxMs: number;
  readonly meanRecomputes: number;
  readonly maxRecomputes: number;
}
const categoryStats = (idxs: readonly number[], times: readonly number[], recomputes: readonly number[]): CategoryStats => {
  if (idxs.length === 0) return { count: 0, meanMs: NaN, maxMs: NaN, meanRecomputes: NaN, maxRecomputes: NaN };
  const ts = idxs.map((i) => times[i]!);
  const rs = idxs.map((i) => recomputes[i]!);
  return { count: idxs.length, meanMs: mean(ts), maxMs: Math.max(...ts), meanRecomputes: mean(rs), maxRecomputes: Math.max(...rs) };
};

// ── one full N-scale run ──────────────────────────────────────────────────────
interface RunResult {
  readonly n: number;
  readonly iters: number;
  readonly chunkCount: number;
  readonly markOpsCount: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly mean: number;
  readonly recomputeHist: Map<number, number>;
  readonly phaseMeans: { markIndex: number; dirtyDetect: number; rebuild: number; assemble: number; total: number };
  readonly kindCounts: Map<OpKind, number>;
  readonly frontStats: CategoryStats; // ADR 009 tail: insert@0/delete@0
  readonly nonFrontStats: CategoryStats;
  readonly wideToggleStats: CategoryStats; // inherent O(range) tail
}

const runAtScale = (n: number, iters: number, seed: number): RunResult => {
  process.stderr.write(`\n[N=${n}] building base doc (${n} live positions, marker every ${MARKER_EVERY})…\n`);
  const { runs, markerIds } = buildBaseRuns(n);
  const baseDoc: Doc = { store: sumTree(runs), markOps: [] };
  const chunkCount = [...baseDoc.store.chunks()].length;

  process.stderr.write(`[N=${n}] applying mark ops (~5% boundary density, bold/italic/link overlapping)…\n`);
  const markOps = buildMarkOps(baseDoc, n);
  let docWithMarks = baseDoc;
  for (const op of markOps) docWithMarks = applyOp(docWithMarks, op);
  const markOpsCount = docWithMarks.markOps.length;
  process.stderr.write(`[N=${n}] chunks=${chunkCount}  markOps=${markOpsCount}\n`);

  process.stderr.write(`[N=${n}] generating ${iters} keystroke ops (front-edit p=${FRONT_EDIT_PROB}, wide-toggle p=${WIDE_TOGGLE_PROB})…\n`);
  const rnd = mulberry32(seed ^ n);
  const kindCounts = new Map<OpKind, number>();
  const ops: Op[] = [];
  const frontFlags: boolean[] = [];
  const wideFlags: boolean[] = [];
  let planDoc = docWithMarks;
  for (let i = 0; i < iters; i++) {
    const { op, kind, front, wide } = genKeystroke(planDoc, rnd, i, markerIds);
    ops.push(op);
    frontFlags.push(front);
    wideFlags.push(wide);
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
    planDoc = applyOp(planDoc, op);
  }

  // Pass A: real projector() — clean, uninstrumented p50/p95/p99.
  process.stderr.write(`[N=${n}] pass A: real projector() timing…\n`);
  let docA = docWithMarks;
  const proj = projector();
  proj.project(docA); // warm up (not timed)
  const times: number[] = [];
  const recomputes: number[] = [];
  const recomputeHist = new Map<number, number>();
  for (const op of ops) {
    docA = applyOp(docA, op);
    const t0 = performance.now();
    const tree = proj.project(docA);
    times.push(performance.now() - t0);
    sink += tree.children.length;
    const rc = proj.recomputes();
    recomputes.push(rc);
    recomputeHist.set(rc, (recomputeHist.get(rc) ?? 0) + 1);
  }

  const frontIdxs: number[] = [], nonFrontIdxs: number[] = [], wideIdxs: number[] = [];
  for (let i = 0; i < iters; i++) {
    (frontFlags[i] ? frontIdxs : nonFrontIdxs).push(i);
    if (wideFlags[i]) wideIdxs.push(i);
  }
  const frontStats = categoryStats(frontIdxs, times, recomputes);
  const nonFrontStats = categoryStats(nonFrontIdxs, times, recomputes);
  const wideToggleStats = categoryStats(wideIdxs, times, recomputes);

  // Pass B: profiledProjector() over the SAME op sequence — per-phase breakdown.
  process.stderr.write(`[N=${n}] pass B: profiled projector() phase timing…\n`);
  let docB = docWithMarks;
  const pproj = profiledProjector();
  pproj.project(docB); // warm up
  const phaseSums = { markIndex: 0, dirtyDetect: 0, rebuild: 0, assemble: 0, total: 0 };
  for (const op of ops) {
    docB = applyOp(docB, op);
    const ph = pproj.project(docB);
    phaseSums.markIndex += ph.markIndexMs;
    phaseSums.dirtyDetect += ph.dirtyDetectMs;
    phaseSums.rebuild += ph.rebuildMs;
    phaseSums.assemble += ph.assembleMs;
    phaseSums.total += ph.totalMs;
  }

  const sorted = [...times].sort((a, b) => a - b);
  return {
    n, iters, chunkCount, markOpsCount,
    p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99),
    mean: mean(times),
    recomputeHist,
    phaseMeans: {
      markIndex: phaseSums.markIndex / iters,
      dirtyDetect: phaseSums.dirtyDetect / iters,
      rebuild: phaseSums.rebuild / iters,
      assemble: phaseSums.assemble / iters,
      total: phaseSums.total / iters,
    },
    kindCounts,
    frontStats, nonFrontStats, wideToggleStats,
  };
};

// ── reporting ────────────────────────────────────────────────────────────────
const printResult = (r: RunResult): void => {
  console.log("\n" + "=".repeat(78));
  console.log(`N = ${r.n.toLocaleString()} live positions  (${r.iters} keystroke iterations)`);
  console.log("=".repeat(78));
  console.log(`  chunks           : ${r.chunkCount.toLocaleString()}`);
  console.log(`  markOps          : ${r.markOpsCount.toLocaleString()}`);
  console.log(`  op kind mix      : ${[...r.kindCounts.entries()].map(([k, c]) => `${k}=${c}`).join("  ")}`);
  console.log(`\n  project(doc) total latency (real projector(), uninstrumented):`);
  console.log(`    mean : ${msFmt(r.mean)}`);
  console.log(`    p50  : ${msFmt(r.p50)}`);
  console.log(`    p95  : ${msFmt(r.p95)}`);
  console.log(`    p99  : ${msFmt(r.p99)}`);

  console.log(`\n  per-phase breakdown (profiledProjector(), mean ms/keystroke, % of phase-sum total):`);
  const { markIndex, dirtyDetect, rebuild, assemble, total } = r.phaseMeans;
  const row = (label: string, v: number): string =>
    `    ${label.padEnd(22)}${msFmt(v).padStart(14)}${pctFmt(total > 0 ? v / total : 0).padStart(10)}`;
  console.log(row("buildMarkIndex", markIndex));
  console.log(row("dirty-detect (delta)", dirtyDetect));
  console.log(row("dirty-chunk rebuild", rebuild));
  console.log(row("assembleForest", assemble));
  console.log(`    ${"TOTAL (phase sum)".padEnd(22)}${msFmt(total).padStart(14)}`);

  console.log(`\n  recomputes-per-keystroke histogram (chunks rebuilt, real projector()):`);
  const keys = [...r.recomputeHist.keys()].sort((a, b) => a - b);
  for (const k of keys) {
    const count = r.recomputeHist.get(k)!;
    console.log(`    ${String(k).padStart(4)} chunks  x${String(count).padStart(6)}  (${pctFmt(count / r.iters)})`);
  }

  const catRow = (label: string, c: CategoryStats): string =>
    `    ${label.padEnd(28)}n=${String(c.count).padStart(5)}  mean=${msFmt(c.meanMs).padStart(12)}  max=${msFmt(c.maxMs).padStart(12)}  meanRecomputes=${c.meanRecomputes.toFixed(1).padStart(8)}  maxRecomputes=${String(c.maxRecomputes).padStart(6)}`;
  console.log(`\n  front-of-doc edit tail (insert@0/delete@0 — ADR 009, NOT averaged into the headline p50/p95 discussion):`);
  console.log(catRow("front-of-doc edits", r.frontStats));
  console.log(catRow("everything else", r.nonFrontStats));
  console.log(`\n  wide mark-toggle tail (inherent O(range) — legitimately expensive, reported not hidden):`);
  console.log(catRow("wide toggles", r.wideToggleStats));
};

// ── island-bearing doc bench: a table island, edited cell-by-cell ───────────
// M2's known limitation (docs/superpowers/sdd/task-11-brief.md, m2-incremental-
// redesign.md "Known limitations"): island slots re-project WHOLESALE — an island
// run's chunk carries `projectPure(slotDoc)` per cell in `buildChunkItems`
// (packages/projection/src/projector.ts), so editing ONE cell re-runs the pure
// oracle `project()` over EVERY cell in the table, every keystroke, whenever that
// chunk is dirty. Also: `applyOp`'s path-op branch (packages/model/src/ops.ts)
// always rebuilds the OUTER store via `arrayStore(runs, nextVersion(doc))` —
// i.e. a path-scoped (in-cell) edit collapses the outer SumTree doc to a SINGLE
// arrayStore chunk, so after the first cell edit every subsequent edit ANYWHERE
// in the outer doc dirties that one chunk (whole-document rebuild). Both are real,
// separate M2 costs — surfaced here, not fixed (out of scope, same as the store
// costs in ADR 009).
const TABLE_ROWS = 12;
const TABLE_COLS = 12;
const CELL_CHARS = 12;
const OUTER_PAD = 2000; // surrounding paragraph text on each side of the island

const buildIslandDoc = (): { doc: Doc; rowIds: PositionId[]; colIds: PositionId[] } => {
  const rowIds = Array.from({ length: TABLE_ROWS }, (_, r) => pid("row", r));
  const colIds = Array.from({ length: TABLE_COLS }, (_, c) => pid("col", c));
  const cells: Record<string, Doc> = {};
  for (const rowId of rowIds) {
    for (const colId of colIds) {
      const cellId = pid(`cell${rowId.counter}_${colId.counter}`, 0);
      cells[cellKey(rowId, colId)] = { store: arrayStore([text(cellId, "z".repeat(CELL_CHARS))]), markOps: [] };
    }
  }
  const islandId = pid("table", 0);
  const island = tableIsland(islandId, rowIds, colIds, cells);
  const outerRuns: Run[] = [
    text(pid("outerA", 0), "x".repeat(OUTER_PAD)),
    island,
    text(pid("outerB", 0), "x".repeat(OUTER_PAD)),
  ];
  return { doc: { store: sumTree(outerRuns), markOps: [] }, rowIds, colIds };
};

interface IslandRunResult {
  readonly cellCount: number;
  readonly islandLiveChars: number;
  readonly iters: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly mean: number;
}

const runIslandBench = (iters: number, seed: number): IslandRunResult => {
  process.stderr.write(`\n[island] building table doc (${TABLE_ROWS}x${TABLE_COLS} cells, ${CELL_CHARS} chars/cell, ${OUTER_PAD * 2} outer chars)…\n`);
  const { doc: baseDoc, rowIds, colIds } = buildIslandDoc();
  const cellCount = rowIds.length * colIds.length;
  const islandLiveChars = cellCount * CELL_CHARS;

  const rnd = mulberry32(seed);
  const proj = projector();
  proj.project(baseDoc); // warm up

  process.stderr.write(`[island] running ${iters} in-cell keystrokes…\n`);
  let d = baseDoc;
  const times: number[] = [];
  for (let i = 0; i < iters; i++) {
    const rowId = rowIds[Math.floor(rnd() * rowIds.length)]!;
    const colId = colIds[Math.floor(rnd() * colIds.length)]!;
    const path = [{ islandId: pid("table", 0), slotId: cellKey(rowId, colId) }];
    const cellDoc = ((): Doc => {
      const isl = [...d.store.runs()].find((r) => r.kind === "island");
      if (!isl || isl.kind !== "island") throw new Error("island run missing");
      return isl.slots[cellKey(rowId, colId)]!;
    })();
    const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
    const op = { ...spliceAt(cellDoc, 0, 0, [text(pid(`icell${i}`, 0), ch)]), path };
    d = applyOp(d, op);
    const t0 = performance.now();
    const tree = proj.project(d);
    times.push(performance.now() - t0);
    sink += tree.children.length;
  }

  const sorted = [...times].sort((a, b) => a - b);
  return { cellCount, islandLiveChars, iters, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), mean: mean(times) };
};

const printIslandResult = (r: IslandRunResult): void => {
  console.log("\n" + "=".repeat(78));
  console.log(`Island-bearing doc  (table: ${r.cellCount} cells, ${r.islandLiveChars} live chars inside the island, ${r.iters} in-cell keystrokes)`);
  console.log("=".repeat(78));
  console.log(`  project(doc) latency editing INSIDE one cell at a time (real projector()):`);
  console.log(`    mean : ${msFmt(r.mean)}`);
  console.log(`    p50  : ${msFmt(r.p50)}`);
  console.log(`    p95  : ${msFmt(r.p95)}`);
  console.log(`    p99  : ${msFmt(r.p99)}`);
  console.log(`  (every cell edit re-projects ALL ${r.cellCount} cells wholesale, AND collapses the`);
  console.log(`   outer doc to a single arrayStore chunk after the first path op — known M2 limits.)`);
};

// ── main ─────────────────────────────────────────────────────────────────────
const main = (): void => {
  console.log("=".repeat(78));
  console.log("M2 projection benchmark — final keystroke latency (SumTree backend)");
  console.log(`node ${process.version}  gc=${typeof globalThis.gc === "function" ? "exposed" : "unavailable"}`);
  console.log("=".repeat(78));

  // Task 11 final measurement: N=100k at a realistic keystroke-count sample (2000
  // iters), and N=1M at a MUCH smaller iteration count. The 1M count is small
  // (not because projection is slow — it's ~2.5ms p50 — but because BUILDING the
  // 1M doc and applying each keystroke's `applySplice` is itself O(n) — ~430ms/op
  // at 1M per the M1 verdict, doc.model/m1-store-verdict.md §2 — and this bench
  // applies every op THREE times (plan pass + real-projector pass + profiled-
  // projector pass), so even 100 iters costs ~2-3 minutes of pure applySplice
  // time, separate from and not counted in the project() latency reported below.
  printResult(runAtScale(100_000, 2000, 0xC0FFEE));
  printResult(runAtScale(1_000_000, 100, 0xC0FFEE));

  printIslandResult(runIslandBench(60, 0xC0FFEE));

  if (Number.isNaN(sink)) console.log("sink", sink);
  console.log("\n[done]");
};

main();
