// Committed project-phase sub-phase attribution bench. Replays the SAME fixture +
// keystroke stream as projection-bench.ts, but with the projector's committed,
// env-flagged per-sub-phase timers (`setProjPhases`/`resetProjPhases`/
// `projPhaseTimings`, see projector.ts) switched on, attributing the project()
// wall-time to a specific pass with a NUMBER. Run: pnpm bench:attrib
import {
  sumTree, pid, text, marker, turnInto, spliceAt, applyOp,
  type Run, type Doc, type Op, type PositionId,
} from "@zettel/model";
import { setProjPhases, resetProjPhases, projPhaseTimings, type ProjPhaseTimings } from "@zettel/projection/testing";
import { addMark, projector, removeMark } from "@zettel/test-islands/bound";

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const MARKER_EVERY = 100;
const buildBaseRuns = (n: number): { runs: Run[]; markerIds: PositionId[] } => {
  const runs: Run[] = [];
  const markerIds: PositionId[] = [];
  let counter = 0, live = 0;
  while (live < n) {
    const chunk = Math.min(MARKER_EVERY - 1, n - live);
    runs.push(text(pid("base", counter), "x".repeat(chunk)));
    counter += chunk; live += chunk;
    if (live < n) {
      const id = pid("base", counter);
      runs.push(marker(id, "paragraph")); markerIds.push(id);
      counter += 1; live += 1;
    }
  }
  return { runs, markerIds };
};

const MARK_TYPES = ["bold", "italic", "link"] as const;
const MARK_SPAN = 60;
const buildMarkOps = (baseDoc: Doc, n: number): Op[] => {
  const ops: Op[] = [];
  let mc = 0;
  for (let t = 0; t < MARK_TYPES.length; t++) {
    const type = MARK_TYPES[t]!;
    for (let start = t * 20; start < n; start += MARK_SPAN) {
      const end = Math.min(start + MARK_SPAN, n);
      if (end <= start) continue;
      ops.push(addMark(baseDoc, start, end, type, pid(`mk${type}`, mc++), true));
    }
  }
  return ops;
};

const CHARS = "abcdefghijklmnopqrstuvwxyz";
const pickLiveMarker = (d: Doc, markerIds: readonly PositionId[], rnd: () => number): PositionId | null => {
  for (let tries = 0; tries < 8; tries++) {
    const id = markerIds[Math.floor(rnd() * markerIds.length)]!;
    if (d.store.offsetOf(id) !== null && !d.store.isDeleted(id)) return id;
  }
  return null;
};
const FRONT_EDIT_PROB = 0.02, WIDE_TOGGLE_PROB = 0.03;
const KIND_LABELS = ["insert", "delete", "toggleMark", "turnInto"] as const;
const genKeystroke = (d: Doc, rnd: () => number, i: number, markerIds: readonly PositionId[]): Op => {
  const live = d.store.liveLength();
  if (rnd() < FRONT_EDIT_PROB) {
    if (live > 0 && rnd() < 0.5) return spliceAt(d, 0, 1, undefined, undefined, undefined, pid(`del${i}`, 0));
    return spliceAt(d, 0, 0, [text(pid(`front${i}`, 0), CHARS[Math.floor(rnd() * CHARS.length)]!)]);
  }
  const kind = KIND_LABELS[Math.floor(rnd() * 4)]!;
  if (kind === "insert") return spliceAt(d, Math.floor(rnd() * (live + 1)), 0, [text(pid(`ins${i}`, 0), CHARS[Math.floor(rnd() * CHARS.length)]!)]);
  if (kind === "delete" && live > 0) return spliceAt(d, Math.floor(rnd() * live), 1, undefined, undefined, undefined, pid(`del${i}`, 0));
  if (kind === "toggleMark") {
    const wide = rnd() < WIDE_TOGGLE_PROB;
    const off = Math.floor(rnd() * live);
    const rangeLen = wide ? Math.min(live, 200 + Math.floor(rnd() * 4000)) : 1 + Math.floor(rnd() * 5);
    const from = Math.min(off, Math.max(0, live - 1));
    const to = Math.min(from + rangeLen, live);
    const id = pid(`toggle${i}`, 0);
    return i % 2 === 0 ? addMark(d, from, to, "bold", id, true) : removeMark(d, from, to, "bold", id);
  }
  if (kind === "turnInto") {
    const markerId = pickLiveMarker(d, markerIds, rnd);
    if (markerId) return turnInto(d, markerId, i % 2 === 0 ? "heading" : "paragraph", pid(`turn${i}`, 0));
  }
  return spliceAt(d, Math.floor(rnd() * (live + 1)), 0, [text(pid(`fb${i}`, 0), CHARS[Math.floor(rnd() * CHARS.length)]!)]);
};

let sink = 0;
const runAttrib = (n: number, iters: number, seed: number): void => {
  process.stderr.write(`\n[N=${n}] building base doc…\n`);
  const { runs, markerIds } = buildBaseRuns(n);
  const baseDoc: Doc = { store: sumTree(runs), markOps: [] };
  const chunkCount = [...baseDoc.store.chunks()].length;
  let docWithMarks = baseDoc;
  for (const op of buildMarkOps(baseDoc, n)) docWithMarks = applyOp(docWithMarks, op);
  const markOpsCount = docWithMarks.markOps.length;
  process.stderr.write(`[N=${n}] chunks=${chunkCount} markOps=${markOpsCount}; generating ${iters} ops…\n`);

  const rnd = mulberry32(seed ^ n);
  const ops: Op[] = [];
  let planDoc = docWithMarks;
  for (let i = 0; i < iters; i++) { const op = genKeystroke(planDoc, rnd, i, markerIds); ops.push(op); planDoc = applyOp(planDoc, op); }

  const proj = projector();
  let docA = docWithMarks;
  proj.project(docA); // warm up (untimed)
  const projTimes: number[] = [];
  resetProjPhases();
  setProjPhases(true);
  for (const op of ops) {
    docA = applyOp(docA, op);
    const t0 = performance.now();
    const tree = proj.project(docA);
    projTimes.push(performance.now() - t0);
    sink += tree.children.length;
  }
  setProjPhases(false);

  const sorted = [...projTimes].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(0.5 * sorted.length)]!;
  const p95 = sorted[Math.floor(0.95 * sorted.length)]!;
  const totalProj = projTimes.reduce((a, b) => a + b, 0);
  const timings: ProjPhaseTimings = projPhaseTimings();
  const calls = timings.calls;

  console.log("\n" + "=".repeat(78));
  console.log(`PROJECT-PHASE ATTRIBUTION  N=${n.toLocaleString()}  iters=${iters}  chunks=${chunkCount}  markOps=${markOpsCount}`);
  console.log("=".repeat(78));
  console.log(`  project phase p50=${p50.toFixed(4)}ms  p95=${p95.toFixed(4)}ms  mean=${(totalProj / iters).toFixed(4)}ms`);
  console.log(`  sub-phase totals over ${calls} project() calls (mean µs/keystroke, % of summed sub-phases):`);
  const phases = ["pass1_chunklist", "splice_dirty", "mark_dirty", "addops", "pass2_overlap", "pass2_fold", "pass2_total", "pass3_blocks", "pass4_forest"] as const;
  // pass2_total WRAPS overlap+fold, so subtract them to avoid double counting in the % base.
  const pass2Inner = timings.pass2_overlap + timings.pass2_fold;
  const summed = phases.reduce((s, k) => s + timings[k], 0);
  const base = summed - pass2Inner; // pass2_total already includes overlap+fold
  for (const k of phases) {
    const totalMs = timings[k];
    const usPerCall = (totalMs / calls) * 1000;
    const pct = (totalMs / base) * 100;
    const note = k === "pass2_total" ? " (wraps overlap+fold below)" : (k === "pass2_overlap" || k === "pass2_fold") ? "   ↳ within pass2_total" : "";
    console.log(`    ${k.padEnd(16)} ${totalMs.toFixed(1).padStart(9)}ms  ${usPerCall.toFixed(2).padStart(9)}µs  ${pct.toFixed(1).padStart(5)}%${note}`);
  }
  console.log(`    ${"—".repeat(16)}`);
  const summedUsPerKeystroke = (base / calls) * 1000;
  const measuredUsPerKeystroke = (totalProj / iters) * 1000;
  console.log(`    summed sub-phases (excl. double-count): ${base.toFixed(1)}ms total, ${summedUsPerKeystroke.toFixed(2)}µs/keystroke  vs measured project mean ${measuredUsPerKeystroke.toFixed(2)}µs`);
  // Self-check: attribution should be near-total (summed sub-phases ≈ measured project mean).
  const ratio = summedUsPerKeystroke / measuredUsPerKeystroke;
  if (ratio < 0.7 || ratio > 1.3) {
    console.log(`    WARNING: summed/measured ratio ${ratio.toFixed(2)} outside [0.7, 1.3] — attribution may be missing a phase.`);
  }
};

const envInt = (name: string, dflt: number): number => {
  const v = process.env[name]; const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
};
runAttrib(envInt("ATTRIB_N1", 100_000), envInt("ATTRIB_ITERS1", 1000), 0xC0FFEE);
runAttrib(envInt("ATTRIB_N2", 1_000_000), envInt("ATTRIB_ITERS2", 300), 0xC0FFEE);
if (Number.isNaN(sink)) console.log(sink);
console.log("\n[done]");
