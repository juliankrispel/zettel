import { pid, pidEquals, type PositionId } from "./ids.js";
import { positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";

export interface Splice {
  readonly op: "splice";
  readonly deleteIds: readonly PositionId[];
  readonly insert?: { readonly after: AnchorRef; readonly content: readonly Run[] };
}
export type Op = Splice;

const idOfPositionInRun = (r: Run, i: number): PositionId =>
  r.kind === "marker" ? r.id : pid(r.startId.agent, r.startId.counter + i);

// Expand runs to a flat position list, filter deletes, insert content after `after`, re-compress text.
export const applyOp = (doc: Doc, op: Op): Doc => {
  const del = new Set(op.deleteIds.map((p) => `${p.agent}:${p.counter}`));
  const keep = (p: PositionId) => !del.has(`${p.agent}:${p.counter}`);

  type Atom = { id: PositionId; run: Run; index: number };
  const atoms: Atom[] = [];
  for (const r of doc.runs)
    for (let i = 0; i < runLength(r); i++) {
      const id = idOfPositionInRun(r, i);
      if (keep(id)) atoms.push({ id, run: r, index: i });
    }

  const out: Atom[] = [];
  const insert = op.insert;
  const emitInsert = () => {
    if (!insert) return;
    for (const r of insert.content)
      for (let i = 0; i < runLength(r); i++) out.push({ id: idOfPositionInRun(r, i), run: r, index: i });
  };

  if (insert && insert.after === "doc-start") emitInsert();
  for (const a of atoms) {
    out.push(a);
    if (insert && insert.after !== "doc-start" && pidEquals(a.id, insert.after)) emitInsert();
  }

  return recompress(out);
};

const recompress = (atoms: { id: PositionId; run: Run; index: number }[]): Doc => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind === "marker") { runs.push(a.run); continue; }
    const ch = a.run.text[a.index]!;
    if (last && last.kind === "text" && last.attrs === a.run.attrs &&
        last.startId.agent === a.id.agent && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else {
      runs.push({ kind: "text", startId: a.id, text: ch, attrs: a.run.attrs });
    }
  }
  return { runs };
};

export const spliceAt = (
  doc: Doc, offset: number, deleteCount: number,
  content?: readonly Run[], after?: AnchorRef,
): Splice => {
  const deleteIds: PositionId[] = [];
  for (let i = 0; i < deleteCount; i++) deleteIds.push(positionIdAt(doc, offset + i));
  const left: AnchorRef = after ?? (offset === 0 ? "doc-start" : positionIdAt(doc, offset - 1));
  return content && content.length ? { op: "splice", deleteIds, insert: { after: left, content } } : { op: "splice", deleteIds };
};
