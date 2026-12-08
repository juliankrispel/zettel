// Who wrote, marked and deleted what: read off the document through `@zettel/editor`'s public surface.
import { isLiveClaim, resolveAnchor, retiredSet, stampCompare, type Doc, type MarkOp, type PositionId } from "@zettel/editor";

/** The peer that wrote `id`. The address IS the byline: a PositionId's peer is its author, a field
 *  read that cannot drift (renaming is forbidden). Works on a tombstoned id: the id carries its
 *  author regardless of liveness. */
export const authorOf = (id: PositionId): string => id.peer;

/** The authorship map of a live-space range [from, to): one segment per MAXIMAL contiguous
 *  same-peer span. RLE run boundaries ARE authorship boundaries (a text run's chars share one
 *  startId.peer), so this is exact and O(runs). */
export const authorship = (doc: Doc, from: number, to: number): readonly { from: number; to: number; peer: string }[] => {
  const out: { from: number; to: number; peer: string }[] = [];
  let off = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted === true) continue; // live space
    const len = r.kind === "text" ? r.text.length : 1;
    const peer = r.kind === "text" ? r.startId.peer : r.id.peer;
    const runFrom = off;
    off += len;
    const segFrom = Math.max(runFrom, from);
    const segTo = Math.min(off, to);
    if (segFrom >= segTo) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.peer === peer && last.to === segFrom) last.to = segTo; // coalesce adjacent same-peer
    else out.push({ from: segFrom, to: segTo, peer });
  }
  return out;
};

/** The winning claim of `markType` at `offset`, the op itself, id included: the per-offset LWW
 *  fold (half-open [s,e), winner by stampCompare(op.id): the clock, then peer, then counter),
 *  over live claims only (a retired claim has no author to credit, and a retirement is not itself
 *  a claim). Its `id.peer`, for an `add`, is who applied the mark: who bolded is not who wrote. */
export const markOpAt = (doc: Doc, offset: number, markType: string): MarkOp | undefined => {
  const retired = retiredSet(doc.markOps);
  let winner: MarkOp | undefined;
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue;
    if (op.type !== markType) continue;
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue;
    if (winner === undefined || stampCompare(op.id, winner.id) > 0) winner = op;
  }
  return winner;
};

/** Who tombstoned `id`, off the liveness register: the run owning `id`, if deleted, reports its
 *  livenessId.peer (the op that flipped its liveness). Undefined for a live position, a
 *  never-deleted atom (no livenessId), or a foreign id. */
export const deleterOf = (doc: Doc, id: PositionId): string | undefined => {
  for (const r of doc.store.runs()) {
    const owns = r.kind === "text"
      ? r.startId.peer === id.peer && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length
      : r.id.peer === id.peer && r.id.counter === id.counter;
    if (!owns) continue;
    return r.deleted === true && r.livenessId !== undefined ? r.livenessId.peer : undefined;
  }
  return undefined; // foreign id
};
