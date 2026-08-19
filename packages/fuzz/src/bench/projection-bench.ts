// End-to-end keystroke benchmark — DIAGNOSTIC / MEASUREMENT ONLY (not an optimization).
//
// Measures the WHOLE keystroke — `applyOp` (the edit: applySplice / markOps append /
// replaceRun) FOLLOWED BY `projector().project(doc)` (re-projection) — as a single
// unit, on a SumTree-backed doc at realistic scale (N = 100_000 and 1_000_000 live
// positions). This is the milestone's real question: not "is projection incremental"
// (M2 answered that) but "is the whole keystroke — edit + re-project — under budget
// now that (a) `applySplice` is path-copy O(log n + change) instead of rebuild-first
// O(n), and (b) the store's dirty set is bounded so front edits / leaf splits no
// longer cascade the whole doc dirty."
//
// What it records, per N-scale:
//   1. End-to-end per-keystroke latency (applyOp + project), p50/p95/p99, PLUS the
//      edit-phase / project-phase split (each timed independently, same op).
//   2. The `recomputes()` histogram (chunks the projector rebuilt) — the locality
//      evidence: how many keystrokes touch ≤3 chunks.
//   3. [Finding 6] Allocation + GC alongside latency: net heap growth per edit over
//      GC-bracketed windows (transient garbage + retained sharing), and total GC
//      pause time observed during the clean latency pass (`PerformanceObserver`).
//      Path-copy shifts cost to GC; a mean-latency number alone hides it.
//   4. Named tails, broken out not averaged away: front-of-doc edits (the ADR 009
//      cascade the store now bounds) and wide mark toggles (inherent O(range)).
//
// Plus two standalone benches:
//   - Island doc (a table island edited one cell at a time): p50/p99. The outer-store
//     collapse is FIXED (replaceRun keeps the outer sumTree — see ops.ts); per-cell
//     wholesale reprojection is still deferred.
//   - Cheap history: retain N intermediate store versions of a 100k doc, measure the
//     retained memory (expect O(N log n), not O(N·n) — structural sharing), then
//     project/materialize a SAMPLE of the OLD versions and assert they still match
//     their capture-time snapshot (immutability: sharing didn't corrupt them).
//
// Run: `pnpm bench:projection` (node --expose-gc --max-old-space-size, see package.json).

import {
  sumTree, arrayStore, pid, text, marker, addMark, removeMark, turnInto, spliceAt, applyOp,
  materialize,
  type Run, type Doc, type Op, type PositionId,
} from "@zettel/model";
import { tableIsland, cellKey } from "@zettel/test-islands";
import { projector, project } from "@zettel/projection";
import { stableStringify } from "../conformance.js";
import { PerformanceObserver } from "node:perf_hooks";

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

// ── memory / GC helpers ──────────────────────────────────────────────────────
const gcAvailable = typeof globalThis.gc === "function";
const gcNow = (): void => { if (gcAvailable) globalThis.gc!(); };
const heapUsed = (): number => process.memoryUsage().heapUsed;
const mib = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
const kib = (bytes: number): string => `${(bytes / 1024).toFixed(2)} KiB`;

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
// makes the mark index's per-chunk overlap() query nontrivial.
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

// Occasional front-of-doc edit (insert@0 / delete@0) — the ADR 009 tail that the M2
// verdict measured as catastrophic (front-edit p99 = 86 s at 1M, because SumTree's
// rebuild-first buildTree re-versioned every downstream chunk). This milestone's
// bounded-dirty store is supposed to have killed that cascade; keeping a small but
// nonzero fraction of front edits lets the recomputes histogram and the frontStats
// breakdown below CONFIRM the fix honestly rather than averaging it away (uniform-
// random offsets would put front edits at ~1-in-N and never surface them).
const FRONT_EDIT_PROB = 0.02;
// Occasional wide-range mark toggle (e.g. "select 5000 chars, bold") — legitimately
// O(range): it dirties every chunk it overlaps, which is the CORRECT cost for an edit
// touching that many positions. Reported separately below, not hidden in p50/p95.
const WIDE_TOGGLE_PROB = 0.03;

interface Keystroke { readonly op: Op; readonly kind: OpKind; readonly front: boolean; readonly wide: boolean }

const genKeystroke = (
  d: Doc, rnd: () => number, i: number, markerIds: readonly PositionId[],
): Keystroke => {
  const live = d.store.liveLength();

  if (rnd() < FRONT_EDIT_PROB) {
    if (live > 0 && rnd() < 0.5) return { op: spliceAt(d, 0, 1, undefined, undefined, undefined, pid(`del${i}`, 0)), kind: "delete", front: true, wide: false };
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
    return { op: spliceAt(d, off, 1, undefined, undefined, undefined, pid(`del${i}`, 0)), kind, front: false, wide: false };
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

// ── stats helpers ─────────────────────────────────────────────────────────────
const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
};
const mean = (xs: readonly number[]): number => xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: readonly number[]): number => percentile([...xs].sort((a, b) => a - b), 50);
const msFmt = (ms: number): string => Number.isNaN(ms) ? "n/a" : `${ms.toFixed(4)} ms`;
const pctFmt = (frac: number): string => `${(frac * 100).toFixed(1)}%`;

interface Percentiles { readonly p50: number; readonly p95: number; readonly p99: number; readonly mean: number; readonly max: number }
const percentiles = (times: readonly number[]): Percentiles => {
  const sorted = [...times].sort((a, b) => a - b);
  return { p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), mean: mean(sorted), max: sorted[sorted.length - 1] ?? NaN };
};

// A named subset of keystrokes (e.g. "front-of-doc edits", "wide mark toggles") with
// its own latency/recompute stats, broken out so a tail isn't averaged away or hidden
// inside the overall p50/p95/p99.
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
  readonly total: Percentiles; // applyOp + project (the whole keystroke)
  readonly edit: Percentiles;  // applyOp alone (the edit)
  readonly proj: Percentiles;  // project alone (re-projection)
  readonly recomputeHist: Map<number, number>;
  readonly kindCounts: Map<OpKind, number>;
  readonly frontStats: CategoryStats;    // ADR 009 tail: insert@0/delete@0 — now bounded?
  readonly nonFrontStats: CategoryStats;
  readonly wideToggleStats: CategoryStats; // inherent O(range) tail
  readonly allocPerEditBytes: number;    // median net heap growth per edit over GC-bracketed windows
  readonly gcTotalMs: number;            // total GC pause time during the clean latency pass
  readonly gcCount: number;
}

const runAtScale = (n: number, iters: number, seed: number): RunResult => {
  process.stderr.write(`\n[N=${n}] building base doc (${n} live positions, marker every ${MARKER_EVERY})…\n`);
  const { runs, markerIds } = buildBaseRuns(n);
  const baseDoc: Doc = { store: sumTree(runs), markOps: [], unplaced: new Map() };
  const chunkCount = [...baseDoc.store.chunks()].length;

  process.stderr.write(`[N=${n}] applying mark ops (~5% boundary density, bold/italic/link overlapping)…\n`);
  const markOps = buildMarkOps(baseDoc, n);
  let docWithMarks = baseDoc;
  for (const op of markOps) docWithMarks = applyOp(docWithMarks, op);
  const markOpsCount = docWithMarks.markOps.length;
  process.stderr.write(`[N=${n}] chunks=${chunkCount}  markOps=${markOpsCount}\n`);

  // Plan pass (untimed): pre-generate the Op[] against an evolving planDoc — ops
  // are pure functions of doc content, so replaying them from the same base doc
  // reproduces the identical doc evolution in every timed pass below.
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

  // Latency pass: time applyOp (edit) and project (project) INDEPENDENTLY, same op.
  // No manual gc() here — automatic GC is honest keystroke cost and is observed
  // (not suppressed) via PerformanceObserver.
  process.stderr.write(`[N=${n}] latency pass: applyOp + project per keystroke…\n`);
  let gcTotalMs = 0, gcCount = 0;
  const obs = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) { gcTotalMs += e.duration; gcCount++; }
  });
  obs.observe({ entryTypes: ["gc"] });

  let docA = docWithMarks;
  const proj = projector();
  proj.project(docA); // warm up (not timed)
  const editTimes: number[] = [];
  const projTimes: number[] = [];
  const totalTimes: number[] = [];
  const recomputes: number[] = [];
  const recomputeHist = new Map<number, number>();
  for (const op of ops) {
    const te0 = performance.now();
    docA = applyOp(docA, op);
    const te1 = performance.now();
    const tree = proj.project(docA);
    const tp1 = performance.now();
    const edit = te1 - te0;
    const projMs = tp1 - te1;
    editTimes.push(edit);
    projTimes.push(projMs);
    totalTimes.push(edit + projMs);
    sink += tree.children.length;
    const rc = proj.recomputes();
    recomputes.push(rc);
    recomputeHist.set(rc, (recomputeHist.get(rc) ?? 0) + 1);
  }
  obs.disconnect();

  const frontIdxs: number[] = [], nonFrontIdxs: number[] = [], wideIdxs: number[] = [];
  for (let i = 0; i < iters; i++) {
    (frontFlags[i] ? frontIdxs : nonFrontIdxs).push(i);
    if (wideFlags[i]) wideIdxs.push(i);
  }
  const frontStats = categoryStats(frontIdxs, totalTimes, recomputes);
  const nonFrontStats = categoryStats(nonFrontIdxs, totalTimes, recomputes);
  const wideToggleStats = categoryStats(wideIdxs, totalTimes, recomputes);

  // Allocation pass [Finding 6]: replay the SAME ops on a fresh doc/projector,
  // measuring net heap growth per edit over GC-bracketed windows. gc() at each
  // window START gives a clean floor; the window then applies W keystrokes WITHOUT
  // an intervening gc(), so (heapEnd - heapStart)/W ≈ bytes allocated per keystroke
  // that survived to the window end (transient projector/applySplice garbage +
  // the O(log n) retained path-copy). Median over windows is robust to the odd
  // window an auto-GC fired inside (which undercounts). Kept SEPARATE from the
  // latency pass so the manual gc() calls don't pollute the GC-time figure above.
  process.stderr.write(`[N=${n}] allocation pass: net heap/edit over GC-bracketed windows…\n`);
  const W = 128;
  const allocSamples: number[] = [];
  let docM = docWithMarks;
  const mproj = projector();
  mproj.project(docM);
  for (let w = 0; w < iters; w += W) {
    gcNow();
    const h0 = heapUsed();
    const end = Math.min(iters, w + W);
    for (let i = w; i < end; i++) {
      docM = applyOp(docM, ops[i]!);
      const tree = mproj.project(docM);
      sink += tree.children.length;
    }
    const h1 = heapUsed();
    allocSamples.push((h1 - h0) / (end - w));
  }
  const allocPerEditBytes = median(allocSamples);

  return {
    n, iters, chunkCount, markOpsCount,
    total: percentiles(totalTimes),
    edit: percentiles(editTimes),
    proj: percentiles(projTimes),
    recomputeHist, kindCounts,
    frontStats, nonFrontStats, wideToggleStats,
    allocPerEditBytes, gcTotalMs, gcCount,
  };
};

// ── reporting ────────────────────────────────────────────────────────────────
const BAR = (n: number): number => n >= 1_000_000 ? 8 : 2; // p95 bar: <2ms @100k, <8ms @1M

const printResult = (r: RunResult): void => {
  console.log("\n" + "=".repeat(78));
  console.log(`N = ${r.n.toLocaleString()} live positions  (${r.iters} keystroke iterations)`);
  console.log("=".repeat(78));
  console.log(`  chunks           : ${r.chunkCount.toLocaleString()}`);
  console.log(`  markOps          : ${r.markOpsCount.toLocaleString()}`);
  console.log(`  op kind mix      : ${[...r.kindCounts.entries()].map(([k, c]) => `${k}=${c}`).join("  ")}`);

  const bar = BAR(r.n);
  const verdict = r.total.p95 < bar ? "MET" : "MISS";
  console.log(`\n  END-TO-END keystroke latency = applyOp + project (real projector(), uninstrumented):`);
  console.log(`    mean : ${msFmt(r.total.mean)}`);
  console.log(`    p50  : ${msFmt(r.total.p50)}`);
  console.log(`    p95  : ${msFmt(r.total.p95)}   [bar: < ${bar} ms]  => ${verdict}`);
  console.log(`    p99  : ${msFmt(r.total.p99)}`);
  console.log(`    max  : ${msFmt(r.total.max)}`);

  const phaseRow = (label: string, p: Percentiles): string =>
    `    ${label.padEnd(20)} p50=${msFmt(p.p50).padStart(12)}  p95=${msFmt(p.p95).padStart(12)}  p99=${msFmt(p.p99).padStart(12)}  mean=${msFmt(p.mean).padStart(12)}`;
  console.log(`\n  edit-phase vs project-phase split:`);
  console.log(phaseRow("edit  (applyOp)", r.edit));
  console.log(phaseRow("project (project)", r.proj));

  console.log(`\n  [Finding 6] allocation + GC (path-copy shifts cost to GC — reported next to latency):`);
  console.log(`    net heap / edit (median over GC-bracketed windows): ${kib(r.allocPerEditBytes)}`);
  console.log(`    GC pause total (latency pass)                     : ${r.gcTotalMs.toFixed(2)} ms over ${r.gcCount} collections`);
  console.log(`    GC pause / edit                                   : ${msFmt(r.iters > 0 ? r.gcTotalMs / r.iters : NaN)}`);

  console.log(`\n  recomputes-per-keystroke histogram (chunks rebuilt, real projector()):`);
  const keys = [...r.recomputeHist.keys()].sort((a, b) => a - b);
  const shown = keys.slice(0, 12);
  for (const k of shown) {
    const count = r.recomputeHist.get(k)!;
    console.log(`    ${String(k).padStart(5)} chunks  x${String(count).padStart(6)}  (${pctFmt(count / r.iters)})`);
  }
  if (keys.length > shown.length) {
    const tailKeys = keys.slice(shown.length);
    const tailCount = tailKeys.reduce((s, k) => s + r.recomputeHist.get(k)!, 0);
    console.log(`    ${`>${shown[shown.length - 1]}`.padStart(5)} chunks  x${String(tailCount).padStart(6)}  (${pctFmt(tailCount / r.iters)})  [tail: up to ${keys[keys.length - 1]} chunks]`);
  }

  const catRow = (label: string, c: CategoryStats): string =>
    `    ${label.padEnd(28)}n=${String(c.count).padStart(5)}  mean=${msFmt(c.meanMs).padStart(12)}  max=${msFmt(c.maxMs).padStart(12)}  meanRecomputes=${c.meanRecomputes.toFixed(1).padStart(8)}  maxRecomputes=${String(c.maxRecomputes).padStart(6)}`;
  console.log(`\n  front-of-doc edit tail (insert@0/delete@0 — M2's catastrophic ADR 009 case; now bounded?):`);
  console.log(catRow("front-of-doc edits", r.frontStats));
  console.log(catRow("everything else", r.nonFrontStats));
  console.log(`\n  wide mark-toggle tail (inherent O(range) — legitimately expensive, reported not hidden):`);
  console.log(catRow("wide toggles", r.wideToggleStats));
};

// ── island-bearing doc bench: a table island, edited cell-by-cell ───────────
// Editing one cell path-copies ONLY that island's own chunk/leaf: applyOp's path
// branch (packages/model/src/ops.ts) calls `store.replaceRun(islandId, ...)`, which
// keeps the outer store's backend (the outer sumTree STAYS a sumTree) and leaves
// every other chunk's id + version untouched. The M2-era collapse — where a
// path-scoped edit rebuilt the whole outer store as a single `arrayStore` chunk — is
// FIXED. One known limit remains, out of scope for this milestone: an island run's
// chunk carries `projectPure(slotDoc)` per cell in `buildChunkItems`
// (packages/projection/src/projector.ts), so whenever that ONE island chunk is dirty
// the projector re-projects EVERY cell in the table wholesale. Per-cell incremental
// island projection is the deferred follow-up; the outer-store fix is this milestone's.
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
      cells[cellKey(rowId, colId)] = { store: arrayStore([text(cellId, "z".repeat(CELL_CHARS))]), markOps: [], unplaced: new Map() };
    }
  }
  const islandId = pid("table", 0);
  const island = tableIsland(islandId, rowIds, colIds, cells);
  const outerRuns: Run[] = [
    text(pid("outerA", 0), "x".repeat(OUTER_PAD)),
    island,
    text(pid("outerB", 0), "x".repeat(OUTER_PAD)),
  ];
  return { doc: { store: sumTree(outerRuns), markOps: [], unplaced: new Map() }, rowIds, colIds };
};

interface IslandRunResult {
  readonly cellCount: number;
  readonly islandLiveChars: number;
  readonly iters: number;
  readonly total: Percentiles;
  readonly edit: Percentiles;
  readonly proj: Percentiles;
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
  const editTimes: number[] = [];
  const projTimes: number[] = [];
  const totalTimes: number[] = [];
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
    const te0 = performance.now();
    d = applyOp(d, op);
    const te1 = performance.now();
    const tree = proj.project(d);
    const tp1 = performance.now();
    editTimes.push(te1 - te0);
    projTimes.push(tp1 - te1);
    totalTimes.push(tp1 - te0);
    sink += tree.children.length;
  }

  return {
    cellCount, islandLiveChars, iters,
    total: percentiles(totalTimes), edit: percentiles(editTimes), proj: percentiles(projTimes),
  };
};

const printIslandResult = (r: IslandRunResult): void => {
  console.log("\n" + "=".repeat(78));
  console.log(`Island-bearing doc  (table: ${r.cellCount} cells, ${r.islandLiveChars} live chars inside the island, ${r.iters} in-cell keystrokes)`);
  console.log("=".repeat(78));
  console.log(`  END-TO-END keystroke latency editing INSIDE one cell at a time (applyOp + project):`);
  console.log(`    mean : ${msFmt(r.total.mean)}`);
  console.log(`    p50  : ${msFmt(r.total.p50)}`);
  console.log(`    p95  : ${msFmt(r.total.p95)}`);
  console.log(`    p99  : ${msFmt(r.total.p99)}`);
  console.log(`    edit-phase p50=${msFmt(r.edit.p50)}   project-phase p50=${msFmt(r.proj.p50)}`);
  console.log(`  (outer store stays a sumTree — replaceRun path-copies only the island chunk;`);
  console.log(`   but that one dirty island chunk still re-projects ALL ${r.cellCount} cells wholesale — known limit.)`);
};

// ── cheap-history bench: retain N versions, then USE the old ones ────────────
// M2 held whole trees per version — retaining N versions of an n-position doc cost
// O(N·n). Path-copy (this milestone) shares structure between consecutive versions,
// so retaining N versions should cost O(N log n): each version adds only the O(log n)
// nodes on the path its edit copied, everything else is shared with its neighbours.
// This bench MEASURES that (retained heap for N versions vs the O(N·n) baseline of
// N standalone docs), then PROJECTS/MATERIALIZES a sample of the OLD versions and
// asserts they still match their capture-time snapshot — the immutability property
// (differential.test.ts's "retained old version is never mutated"), proven at scale:
// if a later edit had mutated a node an old version shares, its projection would now
// differ from what it was at capture.
//
// The op stream here is SPLICE-ONLY (insert/delete, occasional front edit) — no
// mark/turnInto ops — deliberately, to isolate the STORE's path-copy sharing: a
// splice `applyOp` returns `{ store: pathCopiedStore, markOps: doc.markOps }`,
// carrying the SAME markOps array by reference (ops.ts), so every retained version
// shares one markOps array and the entire measured retained heap IS the store's
// O(N log n) structural cost — nothing else. (A mark/turnInto op instead allocates a
// fresh full markOps array per version, an O(markOps) cost orthogonal to the store
// sharing this bench is here to demonstrate.)
const genSpliceKeystroke = (d: Doc, rnd: () => number, i: number): Op => {
  const live = d.store.liveLength();
  if (rnd() < FRONT_EDIT_PROB) {
    if (live > 0 && rnd() < 0.5) return spliceAt(d, 0, 1, undefined, undefined, undefined, pid(`del${i}`, 0));
    return spliceAt(d, 0, 0, [text(pid(`hfront${i}`, 0), CHARS[Math.floor(rnd() * CHARS.length)]!)]);
  }
  if (live > 0 && rnd() < 0.4) return spliceAt(d, Math.floor(rnd() * live), 1, undefined, undefined, undefined, pid(`del${i}`, 0)); // delete
  const off = Math.floor(rnd() * (live + 1));
  return spliceAt(d, off, 0, [text(pid(`hins${i}`, 0), CHARS[Math.floor(rnd() * CHARS.length)]!)]); // insert
};
interface HistoryResult {
  readonly n: number;
  readonly versions: number;
  readonly retainedBytes: number;
  readonly perVersionBytes: number;
  readonly oneDocBytes: number;
  readonly naiveBaselineBytes: number; // O(N·n): what M2's whole-tree retention would cost
  readonly buildMeanMs: number;        // mean applyOp+project per retained version
  readonly sampleCount: number;
  readonly allVerified: boolean;
}

const runHistoryBench = (n: number, versions: number, seed: number): HistoryResult => {
  process.stderr.write(`\n[history] building base doc (${n} live positions)…\n`);
  const { runs } = buildBaseRuns(n);
  let docWithMarks: Doc = { store: sumTree(runs), markOps: [], unplaced: new Map() };
  for (const op of buildMarkOps(docWithMarks, n)) docWithMarks = applyOp(docWithMarks, op);

  // Pre-generate a SPLICE-ONLY op stream against an evolving planDoc (see header:
  // isolates the store's path-copy sharing — every version shares one markOps array).
  const rnd = mulberry32(seed);
  const ops: Op[] = [];
  let planDoc = docWithMarks;
  for (let i = 0; i < versions; i++) {
    const op = genSpliceKeystroke(planDoc, rnd, i);
    ops.push(op);
    planDoc = applyOp(planDoc, op);
  }

  // Sample a spread of versions to snapshot at capture and re-verify at the end.
  const sampleIdxs = [0, Math.floor(versions / 4), Math.floor(versions / 2), Math.floor((3 * versions) / 4), versions - 1]
    .filter((v, i, a) => v >= 0 && a.indexOf(v) === i);

  process.stderr.write(`[history] retaining ${versions} versions + snapshotting ${sampleIdxs.length} samples at capture…\n`);
  const proj = projector();
  const retained: Doc[] = [];
  const snaps = new Map<number, { m: string; t: string }>();
  const sampleSet = new Set(sampleIdxs);

  gcNow();
  const heapBefore = heapUsed();
  const buildTimes: number[] = [];
  let d = docWithMarks;
  for (let i = 0; i < versions; i++) {
    const t0 = performance.now();
    d = applyOp(d, ops[i]!);
    const tree = proj.project(d);
    buildTimes.push(performance.now() - t0);
    sink += tree.children.length;
    retained.push(d); // RETAIN — the whole point: all versions stay live simultaneously
    if (sampleSet.has(i)) snaps.set(i, { m: materialize(d), t: stableStringify(project(d)) });
  }
  gcNow();
  const heapAfter = heapUsed();
  const retainedBytes = heapAfter - heapBefore;

  // O(N·n) contrast: heap footprint of ONE standalone full doc at this scale, ×N.
  // (Built fresh + held live so gc() can't reclaim it before the measurement.)
  process.stderr.write(`[history] measuring one standalone doc's footprint for the O(N·n) contrast…\n`);
  gcNow();
  const s0 = heapUsed();
  const { runs: freshRuns } = buildBaseRuns(n);
  const standalone: Doc = { store: sumTree(freshRuns), markOps: [], unplaced: new Map() };
  sink += standalone.store.liveLength();
  gcNow();
  const s1 = heapUsed();
  const oneDocBytes = s1 - s0;

  // USE the old versions: re-project/materialize the samples and assert they still
  // match their capture-time snapshot. `retained` is still fully live here.
  process.stderr.write(`[history] verifying ${sampleIdxs.length} OLD versions still project/materialize correctly…\n`);
  let allVerified = true;
  for (const i of sampleIdxs) {
    const v = retained[i]!;
    const snap = snaps.get(i)!;
    if (materialize(v) !== snap.m || stableStringify(project(v)) !== snap.t) {
      allVerified = false;
      process.stderr.write(`[history] !! version ${i} DIVERGED from its capture snapshot — immutability broken\n`);
    }
  }
  sink += retained.length; // keep `retained` live across the whole measurement

  return {
    n, versions,
    retainedBytes, perVersionBytes: retainedBytes / versions,
    oneDocBytes, naiveBaselineBytes: oneDocBytes * versions,
    buildMeanMs: mean(buildTimes),
    sampleCount: sampleIdxs.length,
    allVerified,
  };
};

const printHistoryResult = (r: HistoryResult): void => {
  console.log("\n" + "=".repeat(78));
  console.log(`Cheap history  (${r.versions} retained versions of a ${r.n.toLocaleString()}-position doc)`);
  console.log("=".repeat(78));
  console.log(`  retained heap for all ${r.versions} versions : ${mib(r.retainedBytes)}`);
  console.log(`  => per retained version                     : ${kib(r.perVersionBytes)}`);
  console.log(`  one standalone full doc                     : ${mib(r.oneDocBytes)}`);
  console.log(`  O(N·n) baseline (M2 whole-tree, ${r.versions}×full) : ${mib(r.naiveBaselineBytes)}`);
  const ratio = r.naiveBaselineBytes > 0 ? r.retainedBytes / r.naiveBaselineBytes : NaN;
  console.log(`  actual / O(N·n) baseline                    : ${(ratio * 100).toFixed(2)}%  (structural sharing — lower is better)`);
  console.log(`  mean applyOp+project per retained version   : ${msFmt(r.buildMeanMs)}`);
  console.log(`  old-version verification (${r.sampleCount} samples)      : ${r.allVerified ? "ALL MATCH capture snapshot (immutability holds)" : "!! DIVERGENCE — immutability BROKEN"}`);
};

// ── main ─────────────────────────────────────────────────────────────────────
// Iteration counts / scales are env-overridable so the same bench can be smoke-run
// cheaply (tiny counts) or run at full scale — the reported numbers always state the
// actual iteration count used, so a reduced run is never mistaken for the real one.
const envInt = (name: string, dflt: number): number => {
  const v = process.env[name];
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
};
const N_100K = envInt("BENCH_N1", 100_000);
const N_100K_ITERS = envInt("BENCH_ITERS1", 2000);
const N_1M = envInt("BENCH_N2", 1_000_000);
const N_1M_ITERS = envInt("BENCH_ITERS2", 500);
const ISLAND_ITERS = envInt("BENCH_ISLAND_ITERS", 60);
const HISTORY_N = envInt("BENCH_HISTORY_N", 100_000);
const HISTORY_VERSIONS = envInt("BENCH_HISTORY_VERSIONS", 1000);

const main = (): void => {
  console.log("=".repeat(78));
  console.log("End-to-end keystroke benchmark — applyOp + project (SumTree backend)");
  console.log(`node ${process.version}  gc=${gcAvailable ? "exposed" : "unavailable"}`);
  console.log("=".repeat(78));

  printResult(runAtScale(N_100K, N_100K_ITERS, 0xC0FFEE));
  printResult(runAtScale(N_1M, N_1M_ITERS, 0xC0FFEE));

  printIslandResult(runIslandBench(ISLAND_ITERS, 0xC0FFEE));

  printHistoryResult(runHistoryBench(HISTORY_N, HISTORY_VERSIONS, 0xBEEF));

  if (Number.isNaN(sink)) console.log("sink", sink);
  console.log("\n[done]");
};

main();
