import { pid, pidEquals, type PositionId } from "./ids.js";
import { positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run, type IslandRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import type { Path, TableChange } from "./islands.js";
import { applyTableChange } from "./islands.js";

export type InsertRef = PositionId | "doc-start";

export interface Splice {
  readonly op: "splice";
  readonly deleteIds: readonly PositionId[];
  readonly insert?: { readonly after: InsertRef; readonly content: readonly Run[] };
  readonly path?: Path;
}
export interface MarkChange {
  readonly op: "mark";
  readonly markOp: MarkOp;
  readonly path?: Path;
}
export interface IslandChange {
  readonly op: "island";
  readonly path?: Path;
  readonly islandId: PositionId;
  readonly change: TableChange;
}
export type Op = Splice | MarkChange | IslandChange;

const idOfPositionInRun = (r: Run, i: number): PositionId =>
  r.kind === "text" ? pid(r.startId.agent, r.startId.counter + i) : r.id;

// Expand runs to a flat position list, filter deletes, insert content after `after`, re-compress text.
export const applyOp = (doc: Doc, op: Op): Doc => {
  const path = op.path ?? [];
  if (path.length > 0) {
    const [step, ...rest] = path;
    const idx = doc.runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, step!.islandId));
    if (idx < 0) return doc; // island deleted -> drop
    const isl = doc.runs[idx] as IslandRun;
    const slot = isl.slots[step!.slotId] ?? { runs: [], markOps: [] };
    const newSlot = applyOp(slot, { ...op, path: rest });
    const runs = doc.runs.slice();
    runs[idx] = { ...isl, slots: { ...isl.slots, [step!.slotId]: newSlot } };
    return { ...doc, runs };
  }

  if (op.op === "mark") return { ...doc, markOps: [...doc.markOps, op.markOp] };

  if (op.op === "island") {
    const idx = doc.runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, op.islandId));
    if (idx < 0) return doc;
    const runs = doc.runs.slice();
    runs[idx] = applyTableChange(doc.runs[idx] as IslandRun, op.change);
    return { ...doc, runs };
  }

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
  const after = insert?.after;
  const emitInsert = () => {
    if (!insert) return;
    for (const r of insert.content)
      for (let i = 0; i < runLength(r); i++) out.push({ id: idOfPositionInRun(r, i), run: r, index: i });
  };

  // Placement of a PositionId anchor:
  //  - present among survivors -> emit immediately after that atom (exact-id match,
  //    which preserves the coincident-insert tiebreak that rebase.ts sets up).
  //  - absent (the anchor position was concurrently deleted) -> re-anchor to the
  //    COLLAPSE POINT: the index equal to the number of surviving atoms whose id
  //    sorts before `after`. Without this, an insert whose anchor was deleted by a
  //    concurrent op would be dropped, breaking convergence (see rebase.test.ts:
  //    "insert into a concurrently deleted range survives").
  //  The collapse count is single-agent-correct and cross-agent-deferred, mirroring
  //  anchor.ts's `survivorsBefore` (different-agent atoms counted wholesale as
  //  "before"). Cross-agent ordering remains a deliberate first cut for the Task 9
  //  fuzz harness / a future ADR.
  const anchorPresent =
    insert && after !== "doc-start" ? atoms.some((a) => pidEquals(a.id, after!)) : false;
  const collapseIndex =
    insert && after !== "doc-start" && !anchorPresent ? survivorsBefore(atoms, after!) : -1;

  if (insert && after === "doc-start") emitInsert();
  for (let k = 0; k < atoms.length; k++) {
    if (k === collapseIndex) emitInsert();
    const a = atoms[k]!;
    out.push(a);
    if (anchorPresent && after !== "doc-start" && pidEquals(a.id, after!)) emitInsert();
  }
  if (collapseIndex === atoms.length) emitInsert(); // collapse point at end of doc

  return { runs: recompress(out), markOps: doc.markOps };
};

// Count surviving atoms ordered before `ref`. The single-agent path coincides
// with anchor.ts's `survivorsBefore` (same-agent atoms compare by counter). The
// different-agent path differs: here every different-agent atom is counted
// wholesale as "before" regardless of document position, whereas anchor.ts
// short-circuits at the ref-containing run. Both are the deliberately-deferred
// cross-agent first cut (Task 9 fuzz harness / a future ADR).
const survivorsBefore = (
  atoms: readonly { id: PositionId }[],
  ref: PositionId,
): number =>
  atoms.reduce(
    (n, a) => n + (a.id.agent !== ref.agent || a.id.counter < ref.counter ? 1 : 0),
    0,
  );

const recompress = (atoms: { id: PositionId; run: Run; index: number }[]): Run[] => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind !== "text") { runs.push(a.run); continue; }
    const ch = a.run.text[a.index]!;
    if (last && last.kind === "text" && last.attrs === a.run.attrs &&
        last.startId.agent === a.id.agent && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else {
      runs.push({ kind: "text", startId: a.id, text: ch, attrs: a.run.attrs });
    }
  }
  return runs;
};

export const spliceAt = (
  doc: Doc, offset: number, deleteCount: number,
  content?: readonly Run[], after?: InsertRef, path?: Path,
): Splice => {
  const deleteIds: PositionId[] = [];
  for (let i = 0; i < deleteCount; i++) deleteIds.push(positionIdAt(doc, offset + i));
  const left: InsertRef = after ?? (offset === 0 ? "doc-start" : positionIdAt(doc, offset - 1));
  const base = content && content.length ? { op: "splice" as const, deleteIds, insert: { after: left, content } } : { op: "splice" as const, deleteIds };
  return path && path.length ? { ...base, path } : base;
};
