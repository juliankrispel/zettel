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
  sumTree, pid, text, marker, addMark, removeMark, turnInto, spliceAt, applyOp, resolveAnchor,
  liveLength as runLiveLength,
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

const genOp = (
  d: Doc, rnd: () => number, i: number, markerIds: readonly PositionId[],
): { op: Op; kind: OpKind } => {
  const live = d.store.liveLength();
  const roll = Math.floor(rnd() * 4);
  const kind = KIND_LABELS[roll]!;

  if (kind === "insert") {
    const off = Math.floor(rnd() * (live + 1));
    const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
    return { op: spliceAt(d, off, 0, [text(pid(`ins${i}`, 0), ch)]), kind };
  }
  if (kind === "delete" && live > 0) {
    const off = Math.floor(rnd() * live);
    return { op: spliceAt(d, off, 1), kind };
  }
  if (kind === "toggleMark") {
    const off = Math.floor(rnd() * live);
    const from = Math.min(off, Math.max(0, live - 1));
    const to = Math.min(from + 1, live);
    const id = pid(`toggle${i}`, 0);
    const op = i % 2 === 0 ? addMark(d, from, to, "bold", id, true) : removeMark(d, from, to, "bold", id);
    return { op, kind };
  }
  if (kind === "turnInto") {
    const markerId = pickLiveMarker(d, markerIds, rnd);
    if (markerId) {
      const blockType = i % 2 === 0 ? "heading" : "paragraph";
      return { op: turnInto(d, markerId, blockType, pid(`turn${i}`, 0)), kind };
    }
  }
  // fallback (live===0 for delete, or no live marker found for turnInto): insert
  const off = Math.floor(rnd() * (live + 1));
  const ch = CHARS[Math.floor(rnd() * CHARS.length)]!;
  return { op: spliceAt(d, off, 0, [text(pid(`fallback${i}`, 0), ch)]), kind: "insert" };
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
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const msFmt = (ms: number): string => `${ms.toFixed(4)} ms`;
const pctFmt = (frac: number): string => `${(frac * 100).toFixed(1)}%`;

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

  process.stderr.write(`[N=${n}] generating ${iters} keystroke ops…\n`);
  const rnd = mulberry32(seed ^ n);
  const kindCounts = new Map<OpKind, number>();
  const ops: Op[] = [];
  let planDoc = docWithMarks;
  for (let i = 0; i < iters; i++) {
    const { op, kind } = genOp(planDoc, rnd, i, markerIds);
    ops.push(op);
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
    planDoc = applyOp(planDoc, op);
  }

  // Pass A: real projector() — clean, uninstrumented p50/p95/p99.
  process.stderr.write(`[N=${n}] pass A: real projector() timing…\n`);
  let docA = docWithMarks;
  const proj = projector();
  proj.project(docA); // warm up (not timed)
  const times: number[] = [];
  const recomputeHist = new Map<number, number>();
  for (const op of ops) {
    docA = applyOp(docA, op);
    const t0 = performance.now();
    const tree = proj.project(docA);
    times.push(performance.now() - t0);
    sink += tree.children.length;
    const rc = proj.recomputes();
    recomputeHist.set(rc, (recomputeHist.get(rc) ?? 0) + 1);
  }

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
};

// ── main ─────────────────────────────────────────────────────────────────────
const main = (): void => {
  console.log("=".repeat(78));
  console.log("M2 projection benchmark — diagnostic per-keystroke profile (SumTree backend)");
  console.log(`node ${process.version}  gc=${typeof globalThis.gc === "function" ? "exposed" : "unavailable"}`);
  console.log("=".repeat(78));

  // DIAGNOSTIC size sweep (fast): shows how per-keystroke cost + the phase breakdown
  // scale with N. A few modest-iter points make the trend visible without the
  // hour-long 1M run. (Final Task 11 restores 100k@2000 + 1M for the verdict.)
  for (const [n, iters] of [[25_000, 400], [50_000, 300], [100_000, 200], [200_000, 120]] as const) {
    printResult(runAtScale(n, iters, 0xC0FFEE));
  }

  if (Number.isNaN(sink)) console.log("sink", sink);
  console.log("\n[done]");
};

main();
