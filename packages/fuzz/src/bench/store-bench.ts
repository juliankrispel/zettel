// M1 store benchmark (Task 5): measure ArrayStore (the permanent oracle /
// differential-harness baseline) vs SumTree across the RunStore surface.
//
// What this proves empirically (numbers, not assumptions):
//   • reads (offsetOf / blockAt / positionIdAt): ~O(n) on ArrayStore, ~flat /
//     O(log n) on SumTree — grown across 1k → 100k → 1M.
//   • applySplice: O(n) on BOTH — SumTree is rebuild-first (spliceRuns →
//     re-chunk → buildTree) with NO path-copy / structural sharing yet, so it
//     delivers NO splice speedup in M1. True O(log n) splice is rider-2.
//   • snapshot retention: retaining every version is NOT sub-linear (no tree
//     sharing) — we report the real per-version byte cost.
//   • fuzz-runtime headline: SumTree vs the ~9.5-min ArrayStore 100k baseline;
//     the win is O(log n) reads, not splice.
//
// Run: `pnpm bench` (node --expose-gc --import tsx). performance.now() and
// process.memoryUsage() are real here — this is a standalone tsx/node script,
// not the vitest sandbox.

import {
  arrayStore, sumTree, pid, text, marker,
  type Run, type RunStore, type PositionId, type InsertRef,
} from "@zettel/model";

// ── deterministic PRNG (mulberry32) so runs are reproducible ─────────────────
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// Prevent dead-code elimination of measured read results.
let sink = 0;

// ── fixture builder ──────────────────────────────────────────────────────────
// N live positions as a handful of long text runs, with a paragraph marker every
// ~64 positions so blockAt has real work. Ids are contiguous base:0..N-1 and all
// live (no tombstones), so a random live id is just pid("base", rand(N)).
const MARKER_EVERY = 64;
const buildRuns = (n: number): Run[] => {
  const runs: Run[] = [];
  let counter = 0;
  let live = 0;
  while (live < n) {
    const chunk = Math.min(MARKER_EVERY - 1, n - live);
    runs.push(text(pid("base", counter), "x".repeat(chunk)));
    counter += chunk;
    live += chunk;
    if (live < n) {
      runs.push(marker(pid("base", counter), "paragraph"));
      counter += 1;
      live += 1;
    }
  }
  return runs;
};

// ── micro-benchmark timer ────────────────────────────────────────────────────
interface BenchOpts {
  readonly warmup: number;
  readonly batch: number;
  readonly budgetMs: number;
  readonly minIters: number;
  readonly maxIters: number;
}

interface BenchResult { readonly nsPerOp: number; readonly iters: number }

const timeOp = (fn: (i: number) => void, o: BenchOpts): BenchResult => {
  for (let i = 0; i < o.warmup; i++) fn(i);
  let iters = 0;
  const t0 = performance.now();
  for (;;) {
    for (let b = 0; b < o.batch; b++) fn(iters++);
    const el = performance.now() - t0;
    if ((iters >= o.minIters && el >= o.budgetMs) || iters >= o.maxIters) {
      return { nsPerOp: (el * 1e6) / iters, iters };
    }
  }
};

const READ_OPTS: BenchOpts = { warmup: 512, batch: 2048, budgetMs: 300, minIters: 20_000, maxIters: 3_000_000 };
const SPLICE_OPTS: BenchOpts = { warmup: 2, batch: 1, budgetMs: 1200, minIters: 5, maxIters: 2000 };

// ── read + splice measurement for one store ──────────────────────────────────
const POOL = 8192;
const POOL_MASK = POOL - 1; // POOL is a power of two

interface StoreMetrics {
  readonly offsetOf: number;   // ns/op
  readonly blockAt: number;    // ns/op
  readonly positionIdAt: number; // ns/op
  readonly applySpliceMs: number; // ms/op
}

const measureStore = (store: RunStore, size: number, rnd: () => number): StoreMetrics => {
  // read pools (setup, not timed)
  const idPool: PositionId[] = Array.from({ length: POOL }, () => pid("base", Math.floor(rnd() * size)));
  const offPool: number[] = Array.from({ length: POOL }, () => Math.floor(rnd() * size));

  const offsetOf = timeOp((i) => {
    const r = store.offsetOf(idPool[i & POOL_MASK]!);
    if (r !== null) sink += r;
  }, READ_OPTS).nsPerOp;

  const positionIdAt = timeOp((i) => {
    sink += store.positionIdAt(offPool[i & POOL_MASK]!).counter;
  }, READ_OPTS).nsPerOp;

  const blockAt = timeOp((i) => {
    const b = store.blockAt(offPool[i & POOL_MASK]!);
    if (b) sink += b.counter;
  }, READ_OPTS).nsPerOp;

  // mid-document single-char insert; base store reused each call (result discarded)
  const midId = store.positionIdAt(size >> 1);
  const content: readonly Run[] = [text(pid("ins", 0), "z")];
  const after: InsertRef = midId;
  let held: RunStore | null = null;
  const spliceNs = timeOp(() => {
    held = store.applySplice([], [], undefined, after, content);
  }, SPLICE_OPTS).nsPerOp;
  if (held) sink += (held as RunStore).fullLength() & 1;

  return { offsetOf, blockAt, positionIdAt, applySpliceMs: spliceNs / 1e6 };
};

// ── snapshot retention (rider 2): keep every intermediate version ────────────
interface RetentionResult {
  readonly wallMs: number;
  readonly heapDeltaBytes: number;
  readonly versions: number;
  readonly perVersionBytes: number;
  readonly approximate: boolean; // true if gc() unavailable
}

const gc: () => void = typeof globalThis.gc === "function" ? (globalThis.gc as () => void) : () => {};
const hasGc = typeof globalThis.gc === "function";

const measureRetention = (factory: (r: readonly Run[]) => RunStore, n: number, edits: number): RetentionResult => {
  const runs = buildRuns(n);
  gc();
  const before = process.memoryUsage().heapUsed;
  const versions: RunStore[] = [];
  let cur = factory(runs);
  versions.push(cur);
  const t0 = performance.now();
  for (let i = 0; i < edits; i++) {
    const mid = cur.liveLength() >> 1;
    const after = cur.positionIdAt(mid);
    cur = cur.applySplice([], [], undefined, after, [text(pid(`snap${i}`, 0), "z")]);
    versions.push(cur); // retain — nothing GC'd
  }
  const wallMs = performance.now() - t0;
  gc();
  const after = process.memoryUsage().heapUsed;
  const heapDeltaBytes = after - before;
  // keep `versions` reachable through the measurement
  sink += versions.length & 1;
  return {
    wallMs,
    heapDeltaBytes,
    versions: versions.length,
    perVersionBytes: heapDeltaBytes / versions.length,
    approximate: !hasGc,
  };
};

// ── fuzz-runtime headline ────────────────────────────────────────────────────
// A direct fuzz loop: K random single-char splices against one backend, and a
// bounded per-step read pass (offsetOf on seen ids + positionIdAt + blockAt) —
// the same read surface the differential harness exercises, which is what made
// the ArrayStore 100k model fuzz ~O(n²) (~9.5 min): per step it does offsetOf
// over every seen id AND positionIdAt/blockAt over every offset, so the per-step
// read work is ~O(n) and each read is O(n) on ArrayStore. We reproduce that cost
// model — a per-step read pass that SCALES with the doc — and time each backend
// ALONE so the ratio is clean. applySplice is O(n) on BOTH and is a fixed +1 per
// step; the divergence that produces the headline is the reads.
interface HarnessStep {
  readonly perStepMs: number;
  readonly steps: number;
}

// Per-step reads scale with n (a full doc-sized pass, mirroring the differential
// harness). One applySplice per step. We measure per-step wall time by running a
// few steps under a budget (with one warmup step) — enough to be stable given a
// single step already touches ~n positions.
const harnessStep = (
  factory: (r: readonly Run[]) => RunStore,
  n: number,
  rnd: () => number,
  budgetMs: number,
  minSteps: number,
  maxSteps: number,
): HarnessStep => {
  let store = factory(buildRuns(n));
  // read pools: random live ids + random offsets (all base:0..n-1 are live)
  const idPool: PositionId[] = Array.from({ length: POOL }, () => pid("base", Math.floor(rnd() * n)));
  const offPool: number[] = Array.from({ length: POOL }, () => Math.floor(rnd() * n));
  const readsPerStep = n; // full doc-sized read pass — the harness cost model

  const doStep = (step: number): void => {
    const live = store.liveLength();
    for (let j = 0; j < readsPerStep; j++) {
      const o = store.offsetOf(idPool[j & POOL_MASK]!);
      if (o !== null) sink += o;
      const off = offPool[j & POOL_MASK]! % live;
      sink += store.positionIdAt(off).counter;
      const b = store.blockAt(off);
      if (b) sink += b.counter;
    }
    store = store.applySplice([], [], undefined, store.positionIdAt(live >> 1), [text(pid(`f${step}`, 0), "z")]);
  };

  doStep(-1); // warmup (also grows doc by 1; negligible)
  const t0 = performance.now();
  let steps = 0;
  for (;;) {
    doStep(steps);
    steps++;
    const el = performance.now() - t0;
    if ((steps >= minSteps && el >= budgetMs) || steps >= maxSteps) {
      return { perStepMs: el / steps, steps };
    }
  }
};

// ── formatting ───────────────────────────────────────────────────────────────
const nsFmt = (ns: number): string => {
  if (ns >= 1e6) return `${(ns / 1e6).toFixed(3)} ms`;
  if (ns >= 1e3) return `${(ns / 1e3).toFixed(3)} µs`;
  return `${ns.toFixed(1)} ns`;
};
const msFmt = (ms: number): string => `${ms.toFixed(4)} ms`;
const ratio = (a: number, b: number): string => (b === 0 ? "—" : `${(a / b).toFixed(2)}×`);
const bytesFmt = (b: number): string => {
  const s = b < 0 ? "-" : "";
  const x = Math.abs(b);
  if (x >= 1 << 30) return `${s}${(x / (1 << 30)).toFixed(2)} GiB`;
  if (x >= 1 << 20) return `${s}${(x / (1 << 20)).toFixed(2)} MiB`;
  if (x >= 1 << 10) return `${s}${(x / (1 << 10)).toFixed(2)} KiB`;
  return `${s}${x} B`;
};
const pad = (s: string, w: number): string => s.padEnd(w);
const padL = (s: string, w: number): string => s.padStart(w);

const sizeLabel = (n: number): string => (n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}k` : `${n}`);

const printReadTable = (
  op: string,
  unit: "ns" | "ms",
  sizes: readonly number[],
  arr: readonly number[],
  sum: readonly number[],
): void => {
  const f = unit === "ns" ? nsFmt : msFmt;
  console.log(`\n${op}  (${unit === "ns" ? "per op" : "ms/op"}) — ratio = ArrayStore / SumTree`);
  console.log(`  ${pad("size", 8)}${padL("ArrayStore", 16)}${padL("SumTree", 16)}${padL("ratio", 10)}`);
  sizes.forEach((s, i) => {
    console.log(`  ${pad(sizeLabel(s), 8)}${padL(f(arr[i]!), 16)}${padL(f(sum[i]!), 16)}${padL(ratio(arr[i]!, sum[i]!), 10)}`);
  });
};

// ── main ─────────────────────────────────────────────────────────────────────
const main = (): void => {
  const sizes = [1_000, 100_000, 1_000_000] as const;
  console.log("=".repeat(78));
  console.log("M1 RunStore benchmark — ArrayStore (oracle) vs SumTree");
  console.log(`node ${process.version}  gc=${hasGc ? "exposed" : "unavailable (heap deltas approximate)"}`);
  console.log("=".repeat(78));

  const arrMetrics: StoreMetrics[] = [];
  const sumMetrics: StoreMetrics[] = [];

  for (const size of sizes) {
    process.stderr.write(`\n[building fixtures for size ${sizeLabel(size)}] …\n`);
    const runs = buildRuns(size);
    const rndA = mulberry32(0x1234 ^ size);
    const rndB = mulberry32(0x1234 ^ size);

    process.stderr.write(`  arrayStore …\n`);
    const as = arrayStore(runs);
    arrMetrics.push(measureStore(as, size, rndA));

    process.stderr.write(`  sumTree …\n`);
    const st = sumTree(runs);
    sumMetrics.push(measureStore(st, size, rndB));
  }

  printReadTable("offsetOf(random live id)", "ns", sizes, arrMetrics.map((m) => m.offsetOf), sumMetrics.map((m) => m.offsetOf));
  printReadTable("blockAt(random live offset)", "ns", sizes, arrMetrics.map((m) => m.blockAt), sumMetrics.map((m) => m.blockAt));
  printReadTable("positionIdAt(random live offset)", "ns", sizes, arrMetrics.map((m) => m.positionIdAt), sumMetrics.map((m) => m.positionIdAt));
  printReadTable("applySplice(mid-doc 1-char insert)", "ms", sizes, arrMetrics.map((m) => m.applySpliceMs), sumMetrics.map((m) => m.applySpliceMs));

  // ── retention ──────────────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(78));
  console.log("Snapshot retention — 100k base, 1000 sequential mid-doc edits, ALL versions held");
  console.log("(rider 2: no structural sharing → expected NOT sub-linear)");
  console.log("=".repeat(78));
  const retArr = measureRetention(arrayStore, 100_000, 1000);
  const retSum = measureRetention(sumTree, 100_000, 1000);
  const printRet = (label: string, r: RetentionResult): void => {
    console.log(`\n  ${label}`);
    console.log(`    versions held   : ${r.versions}`);
    console.log(`    wall clock      : ${r.wallMs.toFixed(1)} ms  (${(r.wallMs / r.versions).toFixed(3)} ms/edit)`);
    console.log(`    heapUsed delta  : ${bytesFmt(r.heapDeltaBytes)}${r.approximate ? " (approx — no --expose-gc)" : ""}`);
    console.log(`    per version     : ${bytesFmt(r.perVersionBytes)}`);
  };
  printRet("ArrayStore", retArr);
  printRet("SumTree", retSum);

  // ── fuzz-runtime headline ────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(78));
  console.log("Fuzz-runtime headline — per harness-step cost (full doc-sized read pass + 1 splice)");
  console.log("mirrors the differential harness cost model (reads over ~every id/offset per step);");
  console.log("each backend timed ALONE. The win is O(log n) reads, NOT splice (O(n) on both).");
  console.log("=".repeat(78));
  const fuzzSizes = [1_000, 10_000, 100_000] as const;
  console.log(`\n  ${pad("doc size", 10)}${padL("ArrayStore/step", 20)}${padL("SumTree/step", 20)}${padL("ratio", 10)}`);
  const arrStep: number[] = [];
  const sumStep: number[] = [];
  for (const n of fuzzSizes) {
    const budget = n >= 100_000 ? 6000 : 4000;
    process.stderr.write(`\n[harness-step n=${sizeLabel(n)}] arrayStore …\n`);
    const ra = harnessStep(arrayStore, n, mulberry32(0xbeef ^ n), budget, 3, 3000);
    process.stderr.write(`[harness-step n=${sizeLabel(n)}] sumTree …\n`);
    const rs = harnessStep(sumTree, n, mulberry32(0xbeef ^ n), budget, 3, 3000);
    arrStep.push(ra.perStepMs);
    sumStep.push(rs.perStepMs);
    console.log(
      `  ${pad(sizeLabel(n), 10)}` +
      `${padL(`${ra.perStepMs.toFixed(3)} ms (${ra.steps})`, 20)}` +
      `${padL(`${rs.perStepMs.toFixed(3)} ms (${rs.steps})`, 20)}` +
      `${padL(ratio(ra.perStepMs, rs.perStepMs), 10)}`,
    );
  }
  const r100 = arrStep[2]! / sumStep[2]!;
  console.log("\n  (n) = steps measured. Per-step cost grows ~O(n) on ArrayStore, ~O(log n) on SumTree.");
  console.log(`  Recorded ArrayStore 100k model-fuzz baseline: ~9.5 min (O(n) reads per id/offset per step).`);
  console.log(`  At 100k the read-dominated harness-step is ${r100.toFixed(1)}× faster on SumTree`);
  console.log(`  → the ~9.5-min ArrayStore run maps to ≈ ${(9.5 / r100).toFixed(1)} min on SumTree (reads O(log n)).`);

  // keep sink observable so nothing is DCE'd
  if (Number.isNaN(sink)) console.log("sink", sink);
  console.log("\n[done]");
};

main();
