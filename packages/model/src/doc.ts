import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength, type Run, type TextRun } from "./runs.js";
import type { MarkOp } from "./marks.js";

export interface Doc { readonly runs: readonly Run[]; readonly markOps: readonly MarkOp[] }

// Helper: return {found, within} for a position id within a run (scans FULL space)
const runContains = (r: Run, id: PositionId): { found: boolean; within?: number } => {
  if (r.kind === "text") {
    const t = r as TextRun;
    if (t.startId.agent === id.agent) {
      const within = id.counter - t.startId.counter;
      if (within >= 0 && within < t.text.length) return { found: true, within };
    }
    return { found: false };
  }
  // Atom run (marker, island, inline-object)
  if (pidEquals(r.id, id)) return { found: true, within: 0 };
  return { found: false };
};

// Helper: extract the id for a position within a run (text: pid at offset, atom: the run's id)
const atomOrTextIdAt = (r: Run, i: number): PositionId => {
  if (r.kind === "text") {
    const t = r as TextRun;
    return pid(t.startId.agent, t.startId.counter + i);
  }
  return r.id;
};

// LIVE space: count live positions only
export const positionCount = (doc: Doc): number => doc.runs.reduce((n, r) => n + liveLength(r), 0);

// LIVE space: walk live positions, return id at live offset
export const positionIdAt = (doc: Doc, offset: number): PositionId => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.deleted) continue; // dead runs contribute no live positions
    const len = runLength(r);
    if (offset < acc + len) return atomOrTextIdAt(r, offset - acc);
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (live count ${acc})`);
};

// LIVE space for live ids, collapse-point for dead ids: scans FULL space, returns LIVE offset
export const offsetOf = (doc: Doc, id: PositionId): number | null => {
  let acc = 0;
  for (const r of doc.runs) {
    const here = runContains(r, id); // does this run cover `id`? (agent+counter range for text, id equality for atoms)
    if (here.found) {
      if (r.deleted) return acc; // collapse point: live count before the dead id
      return r.kind === "text" ? acc + (here.within ?? 0) : acc; // live position's own offset
    }
    acc += liveLength(r);
  }
  return null;
};

// FULL space: check if id is in a deleted run
export const isDeleted = (doc: Doc, id: PositionId): boolean => {
  for (const r of doc.runs) if (runContains(r, id).found) return r.deleted === true;
  return false;
};

// LIVE space: materialize skips dead runs
export const materialize = (doc: Doc): string =>
  doc.runs.filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼")).join("");
