import {
  resolveAnchor, pidCompare, EMPTY_ATTRS, type Attrs, type Doc, type MarkOp,
} from "@zettel/model";

export interface ResolvedMark { readonly op: MarkOp; readonly s: number; readonly e: number } // resolved [s,e)

export interface MarkIndex {
  // MUST equal attributesAt(doc, offset) for every offset — same LWW tiebreak, same
  // half-open [s,e) interval, same add/remove value semantics, same frozen-empty result.
  attrsAt(offset: number): Attrs;
  // Marks whose resolved [s,e) intersects [lo,hi): s < hi && e > lo.
  overlap(lo: number, hi: number): readonly ResolvedMark[];
}

// Resolves every markOp's anchors once (at build time) into a list of ResolvedMark. `attrsAt`
// then folds over pre-resolved numbers instead of re-resolving anchors per query, which is what
// makes this cheaper than attributesAt at each offset (the O(n) anchor RESOLUTIONS are paid once
// here, not once per queried offset).
export const buildMarkIndex = (doc: Doc): MarkIndex => {
  // Kept in original doc.markOps order: attributesAt's LWW fold only replaces the current
  // winner when pidCompare(op.id, cur.id) > 0, so on a tie (equal ids — should not happen with
  // well-formed unique ids, but the oracle's behavior is defined regardless) the FIRST op
  // encountered in doc.markOps order wins. Folding in this same order reproduces that exactly;
  // folding in a re-sorted order (e.g. by start offset) can pick a different winner on ties.
  const resolved: ResolvedMark[] = doc.markOps.map((op) => ({
    op,
    s: resolveAnchor(doc, op.start),
    e: resolveAnchor(doc, op.end),
  }));
  // Separate view sorted by start, for overlap()'s range query — overlap has no ordering oracle
  // to match, so reordering here is safe and sets up a future binary-search lower bound.
  const byStart = [...resolved].sort((a, b) => a.s - b.s);

  const attrsAt = (offset: number): Attrs => {
    const winner = new Map<string, MarkOp>();
    for (const m of resolved) {
      if (offset < m.s || offset >= m.e) continue; // half-open [s, e)
      const cur = winner.get(m.op.type);
      if (cur === undefined || pidCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
    }
    const out: Record<string, unknown> = {};
    for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
    return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
  };

  const overlap = (lo: number, hi: number): readonly ResolvedMark[] =>
    byStart.filter((m) => m.s < hi && m.e > lo);

  return Object.freeze({ attrsAt, overlap });
};
