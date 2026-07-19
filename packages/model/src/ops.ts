import { pid, pidEquals, type PositionId } from "./ids.js";
import { positionIdAt, type Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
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

// Island/path branches rebuild the outer store from scratch via arrayStore(runs), which
// defaults version to 0. Without carrying the prior version forward, that reset could collide
// with a version this store already held under M2's (chunkId, version) memo cache and serve a
// stale cached segment. Read the current version off the (single) arrayStore chunk and bump it,
// so every op — splice, mark, island, path — advances version strictly monotonically.
const nextVersion = (doc: Doc): number => {
  const chunk = [...doc.store.chunks()][0];
  if (!chunk) throw new Error("applyOp: doc.store.chunks() is empty — cannot derive next version");
  return chunk.version + 1;
};

// Expand runs to a flat position list, filter deletes, insert content after `after`, re-compress text.
export const applyOp = (doc: Doc, op: Op): Doc => {
  const path = op.path ?? [];
  if (path.length > 0) {
    const [step, ...rest] = path;
    const runs = [...doc.store.runs()];
    const idx = runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, step!.islandId));
    if (idx < 0) return doc; // island deleted -> drop
    const isl = runs[idx] as IslandRun;
    const slot = isl.slots[step!.slotId] ?? { store: arrayStore([]), markOps: [] };
    const newSlot = applyOp(slot, { ...op, path: rest });
    runs[idx] = { ...isl, slots: { ...isl.slots, [step!.slotId]: newSlot } };
    return { store: arrayStore(runs, nextVersion(doc)), markOps: doc.markOps };
  }

  if (op.op === "mark") return { ...doc, markOps: [...doc.markOps, op.markOp] };

  if (op.op === "island") {
    const runs = [...doc.store.runs()];
    const idx = runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, op.islandId));
    if (idx < 0) return doc;
    runs[idx] = applyTableChange(runs[idx] as IslandRun, op.change);
    return { store: arrayStore(runs, nextVersion(doc)), markOps: doc.markOps };
  }

  // Mark deleted positions dead (retain as tombstones) instead of filtering them
  // out, then insert content — see spliceRuns for the full rationale.
  const insert = op.insert;
  return { store: doc.store.applySplice(op.deleteIds, insert?.after ?? "doc-start", insert?.content ?? []), markOps: doc.markOps };
};

// Expand runs to a flat position list (FULL space), mark `deleteIds` dead as
// tombstones (retained, not filtered), splice `content` in immediately after
// `after`, and re-compress adjacent text atoms back into runs. Pure — no Doc
// dependency — so both applyOp (above) and RunStore backends (array-store.ts)
// can call it. Because tombstones stay in the atom list, an insert's `after`
// id is ALWAYS found (it's never truly removed), so placement below is an
// exact-id match — no collapse-point / survivor-counting machinery needed.
export const spliceRuns = (
  runs: readonly Run[],
  deleteIds: readonly PositionId[],
  after: InsertRef,
  content: readonly Run[],
): Run[] => {
  const del = new Set(deleteIds.map(key));
  type Atom = { id: PositionId; run: Run; index: number; deleted: boolean };
  const atoms: Atom[] = [];
  for (const r of runs)
    for (let i = 0; i < runLength(r); i++) {
      const id = idOfPositionInRun(r, i);
      atoms.push({ id, run: r, index: i, deleted: r.deleted === true || del.has(key(id)) });
    }

  const out: Atom[] = [];
  const contentAtoms: Atom[] = [];
  for (const r of content)
    for (let i = 0; i < runLength(r); i++) contentAtoms.push({ id: idOfPositionInRun(r, i), run: r, index: i, deleted: false });

  if (after === "doc-start") out.push(...contentAtoms);
  for (const a of atoms) {
    out.push(a);
    // Defensive: if `after` were a foreign id (not present in these runs), the
    // insert simply wouldn't be emitted. Unreachable for well-formed ops, since
    // tombstones guarantee any id that was ever present is still present.
    if (after !== "doc-start" && pidEquals(a.id, after)) out.push(...contentAtoms);
  }

  return recompress(out);
};

const key = (p: PositionId): string => `${p.agent}:${p.counter}`;

const recompress = (atoms: { id: PositionId; run: Run; index: number; deleted: boolean }[]): Run[] => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind !== "text") { runs.push(a.deleted ? { ...a.run, deleted: true } : { ...a.run, deleted: false }); continue; }
    const ch = a.run.text[a.index]!;
    if (last && last.kind === "text" && (last.deleted === true) === a.deleted && last.attrs === a.run.attrs &&
        last.startId.agent === a.id.agent && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else {
      runs.push(a.deleted ? { kind: "text", startId: a.id, text: ch, attrs: a.run.attrs, deleted: true } : { kind: "text", startId: a.id, text: ch, attrs: a.run.attrs });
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
