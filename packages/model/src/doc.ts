import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, type Run } from "./runs.js";
import type { MarkOp } from "./marks.js";

export interface Doc { readonly runs: readonly Run[]; readonly markOps: readonly MarkOp[] }

export const positionCount = (doc: Doc): number => doc.runs.reduce((n, r) => n + runLength(r), 0);

export const positionIdAt = (doc: Doc, offset: number): PositionId => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = runLength(r);
    if (offset < acc + len) {
      if (r.kind === "marker") return r.id;
      return pid(r.startId.agent, r.startId.counter + (offset - acc));
    }
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (count ${acc})`);
};

export const offsetOf = (doc: Doc, id: PositionId): number | null => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") {
      if (pidEquals(r.id, id)) return acc;
    } else if (r.startId.agent === id.agent) {
      const d = id.counter - r.startId.counter;
      if (d >= 0 && d < r.text.length) return acc + d;
    }
    acc += runLength(r);
  }
  return null;
};

export const materialize = (doc: Doc): string =>
  doc.runs.map((r) => (r.kind === "text" ? r.text : " ")).join("");
