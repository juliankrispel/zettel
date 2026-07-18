import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, type Run, type TextRun } from "./runs.js";
import type { MarkOp } from "./marks.js";

export interface Doc { readonly runs: readonly Run[]; readonly markOps: readonly MarkOp[] }

export const positionCount = (doc: Doc): number => doc.runs.reduce((n, r) => n + runLength(r), 0);

const atomId = (r: Run): PositionId | null => (r.kind === "text" ? null : r.id);

export const positionIdAt = (doc: Doc, offset: number): PositionId => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = runLength(r);
    if (offset < acc + len) {
      const aid = atomId(r);
      if (aid) return aid;
      return pid((r as TextRun).startId.agent, (r as TextRun).startId.counter + (offset - acc));
    }
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (count ${acc})`);
};

export const offsetOf = (doc: Doc, id: PositionId): number | null => {
  let acc = 0;
  for (const r of doc.runs) {
    const aid = atomId(r);
    if (aid) {
      if (pidEquals(aid, id)) return acc;
    } else {
      const t = r as TextRun;
      if (t.startId.agent === id.agent) {
        const d = id.counter - t.startId.counter;
        if (d >= 0 && d < t.text.length) return acc + d;
      }
    }
    acc += runLength(r);
  }
  return null;
};

export const materialize = (doc: Doc): string =>
  doc.runs.map((r) => (r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼")).join("");
