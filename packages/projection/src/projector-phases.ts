import type { FallbackSink } from "@zettel/model";

// ── Sub-phase attribution (committed, env-flagged; zero-cost when off) ─────────
// `ZETTEL_PROJ_PHASES=1` (or setProjPhases(true)) enables per-pass wall-time accumulation;
// OFF by default with only a boolean check per pass (no performance.now() calls).
// NOTE: `pass2_total` wraps the whole pass-2 loop, so it already includes `pass2_overlap` +
// `pass2_fold`. Do not sum all fields without subtracting the inner pair.
export interface ProjPhaseTimings {
  pass1_chunklist: number; splice_dirty: number; mark_dirty: number; addops: number;
  pass2_overlap: number; pass2_fold: number; pass2_total: number;
  pass3_blocks: number; pass4_forest: number; calls: number;
}

const phaseAcc: ProjPhaseTimings = {
  pass1_chunklist: 0, splice_dirty: 0, mark_dirty: 0, addops: 0,
  pass2_overlap: 0, pass2_fold: 0, pass2_total: 0, pass3_blocks: 0, pass4_forest: 0, calls: 0,
};

let phasesOn = typeof process !== "undefined" && process.env["ZETTEL_PROJ_PHASES"] === "1";

export const setProjPhases = (on: boolean): void => { phasesOn = on; };

export const resetProjPhases = (): void => {
  (Object.keys(phaseAcc) as (keyof ProjPhaseTimings)[]).forEach((k) => { phaseAcc[k] = 0; });
};

export const projPhaseTimings = (): ProjPhaseTimings => ({ ...phaseAcc });

export const phaseEnabled = (): boolean => phasesOn;
export const phaseTickCall = (): void => { if (phasesOn) phaseAcc.calls++; };
export const phaseStart = (): number => (phasesOn ? performance.now() : 0);
export const phaseAdd = (k: keyof ProjPhaseTimings, t0: number): void => {
  if (phasesOn) phaseAcc[k] += performance.now() - t0;
};

// ── Recompute-from-scratch fallback sink ─────────────────────────────────────
//
// | reason                 | site   | what it costs         | known clients |
// | ---------------------- | ------ | --------------------- | ------------- |
// | `unverified-successor` | pass 1 | O(chunks)             | pass cannot trust `changedChunks()` single-step delta |
// | `cold-start`           | pass 3 | O(chunks) + O(blocks) | first `project()` on a fresh projector |
// | `foreign-lineage`      | pass 3 | O(chunks) + O(blocks) | branch/cross-doc or multi-step advance since last project |
// | `cycle-formed`         | pass 4 | O(blocks)             | indent making a block its own ancestor |
// | `cycle-broken`         | pass 4 | O(blocks)             | indent or removal reopening a prior cycle |
let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};

export const reportProjectorFallback = (reason: string): void => {
  fallbackSink({ layer: "projector", reason });
};
