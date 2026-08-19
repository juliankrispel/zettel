// Undo-engine latency micro-bench (Task 5, invert-mark-basediff slice). NOT a vitest
// gate — a plain standalone script. Proves (with real numbers, not assumptions) that
// production `invert`'s domain restriction (mark-invert.ts's diffDomainFor, "restricted"
// mode) is O(touched range), not O(document): a single mark-op transaction against a
// LARGE document should invert in a few ms regardless of document size, because
// diffMarks only walks the union of this transaction's mark-op spans (plus revived
// segments) — see transaction.ts's invertWith / mark-invert.ts's diffMarks.
//
// Row 1 (small-txn / large-doc) is the row that actually tests locality. It is built on
// a SUMTREE-backed doc (O(log n) offsetOf/positionIdAt), not the `doc()` fixture helper
// (which wraps ArrayStore, O(n) reads — see store-bench.ts). That choice matters here:
// `attributesAt` (marks.ts) calls `resolveAnchor` — which calls the store's `offsetOf` —
// once per markOp per offset scanned, and `emitSegment` (mark-invert.ts) scans every
// offset in the touched range. On ArrayStore that would silently reintroduce an O(range ×
// doc-size) cost UNDER the "restricted" domain, defeating the very thing this bench is
// trying to measure. SumTree keeps each anchor resolution O(log n), so the row's total
// stays close to O(touched range).
//
// Row 2 (large-txn / heavy-marks) is a moderate doc with a single transaction carrying
// hundreds of overlapping mark ops (multiple types, staggered overlapping spans) — the
// shape that exposed the multi-mark undo gap this slice fixed (see docs/war-stories.md,
// "Capping the harness is a bug report"). Its cost is expected to scale with mark count
// (more (type,domain) groups for diffMarks to walk), not with doc size.
//
// Run: `pnpm -w exec tsx packages/fuzz/src/invert-bench.ts`
import {
  pid, sumTree, text, marker, addMark, removeMark, tx, invert, createAllocator,
  debugBuildTreeCount, debugResetBuildTreeCount,
  type Doc, type Op, type Transaction,
} from "@zettel/model";

// ── deterministic PRNG (mulberry32) — same convention as the other bench scripts ────
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const AGENT = "bench";

// ── timing: N inversions of the SAME (before, transaction) pair, report the median ──
// invert() is pure (never mutates `before`), so re-running it N times against identical
// inputs is a legitimate repeated measurement, not a cache-warming artifact of mutation.
const medianMs = (fn: () => void, n: number, warmup: number): number => {
  for (let i = 0; i < warmup; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 === 0 ? (samples[mid - 1]! + samples[mid]!) / 2 : samples[mid]!;
};

const fmt = (ms: number): string => `${ms.toFixed(4)} ms`;

// ── Row 1: small-txn / large-doc ─────────────────────────────────────────────────────
// ~100k text atoms as one contiguous run (built via a single `text()` call — no per-atom
// op loop), then ONE bold-toggle transaction covering a small span near the middle.
const buildLargeDoc = (n: number): Doc => ({
  store: sumTree([text(pid("base", 0), "x".repeat(n))]),
  markOps: [],
  unplaced: new Map(),
});

const runSmallTxnLargeDoc = (docSize: number, spanLen: number, iters: number, warmup: number): { ms: number; touched: number } => {
  const before = buildLargeDoc(docSize);
  const start = Math.floor(docSize / 2);
  const end = start + spanLen;
  const markId = pid("mk", 0);
  const boldOn: Op = addMark(before, start, end, "bold", markId, true);
  const t: Transaction = tx({ origin: "bench", agent: AGENT }, boldOn);
  const alloc = createAllocator(AGENT, 1_000_000);

  const ms = medianMs(() => {
    const inv = invert(t, before, alloc);
    if (inv.barrier) throw new Error("unexpected barrier: single mark op must be invertible");
  }, iters, warmup);

  return { ms, touched: spanLen };
};

// ── Row 2: large-txn / heavy-marks ───────────────────────────────────────────────────
// A moderate doc; ONE transaction carrying hundreds of overlapping mark ops across
// several types, staggered so spans overlap heavily within each type (the shape that
// hid the multi-mark undo gap: telescoping per-op inverses against forward state, rather
// than base-diffing the whole transaction, drifted on exactly this kind of overlap).
const MARK_TYPES = ["bold", "italic", "link", "highlight"] as const;

const buildHeavyMarkTxn = (
  before: Doc, opsPerType: number, spanLen: number, rnd: () => number,
): Transaction => {
  const ops: Op[] = [];
  const docLen = before.store.liveLength();
  let counter = 0;
  for (const type of MARK_TYPES) {
    for (let i = 0; i < opsPerType; i++) {
      const start = Math.floor(rnd() * Math.max(1, docLen - spanLen));
      const end = Math.min(docLen, start + spanLen);
      const id = pid("mk", counter++);
      const action = i % 5 === 4 ? "remove" : "add"; // a fifth are removes, overlapping prior adds
      const op: Op = action === "remove"
        ? removeMark(before, start, end, type, id)
        : addMark(before, start, end, type, id, true);
      ops.push(op);
    }
  }
  return tx({ origin: "bench", agent: AGENT }, ...ops);
};

const runHeavyMarksTxn = (
  docSize: number, opsPerType: number, spanLen: number, iters: number, warmup: number,
): { ms: number; markOpCount: number } => {
  const before: Doc = { store: sumTree([text(pid("base", 0), "x".repeat(docSize))]), markOps: [], unplaced: new Map() };
  const rnd = mulberry32(0xC0FFEE);
  const t = buildHeavyMarkTxn(before, opsPerType, spanLen, rnd);
  const alloc = createAllocator(AGENT, 1_000_000);

  const ms = medianMs(() => {
    const inv = invert(t, before, alloc);
    if (inv.barrier) throw new Error("unexpected barrier: mark-only transaction must be invertible");
  }, iters, warmup);

  return { ms, markOpCount: t.ops.length };
};

// ── Row 3: sumTree revive fast path ────────────────────────────────────────────────
// Undo of a delete reaches applySplice as a reviveIds-only splice. This row times the
// store transition directly: a multi-leaf contiguous delete is applied once, then the
// exact deleted id set is revived repeatedly from that deleted version.
const runSumTreeRevive = (
  docSize: number,
  start: number,
  count: number,
  iters: number,
  warmup: number,
): { ms: number; revived: number; chunksChanged: number } => {
  const runs = Array.from({ length: docSize }, (_, i) => marker(pid("rev-base", i), "paragraph"));
  const deleteIds = Array.from({ length: count }, (_, i) => pid("rev-base", start + i));
  const before = sumTree(runs);
  const deleted = before.applySplice(deleteIds, [], pid("rev-live", 0), "doc-start", []);

  debugResetBuildTreeCount();
  const probe = deleted.applySplice([], deleteIds, pid("rev-live", 1), "doc-start", []);
  if (debugBuildTreeCount() !== 0) throw new Error(`sumTree revive benchmark hit buildTree ${debugBuildTreeCount()} time(s)`);
  if (probe.liveLength() !== before.liveLength()) throw new Error("sumTree revive benchmark failed to restore live length");

  const ms = medianMs(() => {
    const revived = deleted.applySplice([], deleteIds, pid("rev-live", 1), "doc-start", []);
    if (revived.liveLength() !== before.liveLength()) throw new Error("sumTree revive benchmark failed to restore live length");
  }, iters, warmup);

  return { ms, revived: count, chunksChanged: probe.changedChunks().length };
};

// ── main ─────────────────────────────────────────────────────────────────────────────
const main = (): void => {
  const N = 20;
  const WARMUP = 3;

  console.log("=".repeat(78));
  console.log("Undo-engine invert() latency bench — three rows (Task 5 + sumTree revive)");
  console.log(`node ${process.version}, N=${N} inversions/row (median reported), warmup=${WARMUP}`);
  console.log("=".repeat(78));

  const DOC_SIZE = 100_000;
  const SPAN_LEN = 200;
  const row1 = runSmallTxnLargeDoc(DOC_SIZE, SPAN_LEN, N, WARMUP);
  console.log(
    `\nsmall-txn / large-doc   doc=${DOC_SIZE.toLocaleString()} atoms, 1 mark op, ` +
    `touched-span=${row1.touched} atoms  →  median invert() = ${fmt(row1.ms)}`,
  );
  console.log(
    "  (proves domain restriction is local: cost tracks the touched span, not the 100k-atom doc)",
  );

  const HEAVY_DOC_SIZE = 5_000;
  const OPS_PER_TYPE = 75; // × 4 types = 300 overlapping mark ops in one transaction
  const HEAVY_SPAN_LEN = 40;
  const row2 = runHeavyMarksTxn(HEAVY_DOC_SIZE, OPS_PER_TYPE, HEAVY_SPAN_LEN, N, WARMUP);
  console.log(
    `\nlarge-txn / heavy-marks  doc=${HEAVY_DOC_SIZE.toLocaleString()} atoms, ${row2.markOpCount} mark ops ` +
    `(${MARK_TYPES.length} types × ${OPS_PER_TYPE}, span=${HEAVY_SPAN_LEN})  →  median invert() = ${fmt(row2.ms)}`,
  );
  console.log(
    "  (scales with mark-op count / overlap density, not doc size — the shape that hid the multi-mark gap)",
  );

  const REVIVE_DOC_SIZE = 10_000;
  const REVIVE_START = 3_000;
  const REVIVE_COUNT = 4_000;
  const row3 = runSumTreeRevive(REVIVE_DOC_SIZE, REVIVE_START, REVIVE_COUNT, N, WARMUP);
  console.log(
    `\nsumTree revive fast path doc=${REVIVE_DOC_SIZE.toLocaleString()} marker runs, ` +
    `revive=${row3.revived.toLocaleString()} ids, changedChunks=${row3.chunksChanged}  →  ` +
    `median applySplice(reviveIds) = ${fmt(row3.ms)}`,
  );
  console.log(
    "  (undo-shaped revive of a contiguous multi-leaf delete; buildTree count is asserted at 0)",
  );

  console.log("\n[done]");
};

main();
