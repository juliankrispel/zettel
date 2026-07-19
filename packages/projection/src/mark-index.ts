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

// ---- Incremental mark index (Task 9 / design note Mechanism 2) ------------------
//
// Holds resolved marks across `sync` calls instead of re-resolving every anchor on
// every call. Two update modes:
//   - mark append: resolve the new op's two anchors once (O(log n)), insert.
//   - splice re-resolve: a splice touched the doc starting at (a conservative
//     lower bound on) live offset `splicedFrom`. Every cached boundary whose value
//     is < `splicedFrom` is PROVABLY untouched (it sits entirely in the doc's
//     unchanged prefix — see task-9-report.md's proof), so it's left alone at
//     zero cost. Every boundary >= `splicedFrom` is re-resolved via the real
//     `resolveAnchor(newDoc, ...)` — NOT a `+delta` arithmetic shift.
//
// An earlier version of this file shifted `s`/`e` by a uniform `delta` for every
// boundary >= a splice offset. That is wrong in general: `resolveAnchor` special-
// cases "doc-start" (always 0, e.g. a mark created at offset 0 with an
// "after"-biased start) and "doc-end" (always positionCount(doc)), and an
// "after"-biased LIVE anchor resolves to `refLiveOffset + 1`, so a boundary whose
// cached value happens to equal the splice point can either need a shift or need
// to stay put depending on the anchor's bias/kind — a plain numeric shift can't
// tell those apart, but a fixed threshold-then-re-resolve can: re-resolving
// delegates the bias/sentinel/live-vs-dead logic entirely to `resolveAnchor`
// (already proven correct by the `attrsAt == attributesAt` oracle) instead of
// re-deriving it by hand. `splicedFrom` only needs to be a safe LOWER bound (never
// past the true edit point) for this to be correct — using a coarser bound just
// re-resolves a few extra, still-unaffected boundaries, which is a performance
// cost, not a correctness one.
//
// A SECOND earlier version tried to speed the ">= o" scan up with binary search
// over two extra views sorted by s and by e. That's also wrong: "doc-start" and
// "doc-end" sentinel boundaries aren't tied to any structural position in the
// doc, so two sentinel-anchored marks that happen to tie (e.g. both resolve to 0
// before any content exists) can independently re-resolve to DIFFERENT relative
// values — a real counterexample: an empty "expanding" bold mark ({doc-start,
// after}..{doc-end,before}) and an empty "link" mark ({doc-end,before}..
// {doc-start,after}) both start (s=0,e=0) on an empty doc; inserting one
// character re-resolves bold to e=1 but link to e=0 — same old tied value (0),
// different new values, so whichever of the two happened to sit later in a
// sorted-by-e array is no longer >= the one before it. That silently breaks the
// binary search's sortedness precondition on a LATER sync (wrong tail found →
// boundaries that needed re-resolving get skipped). A plain O(n) linear scan
// below has no such precondition — it doesn't require any ordering to be
// consistent across syncs, only that `resolved` itself doesn't need reordering
// (attrsAt's LWW fold is order-independent EXCEPT append order, which the scan
// never touches).
export interface MarkIndexSyncOpts {
  // doc.markOps appended since the last sync, in original (append) order — MUST be
  // inserted preserving that order (see buildMarkIndex's header comment on LWW
  // tie-break-by-first-in-markOps-order).
  readonly newOps: readonly MarkOp[];
  // A conservative lower bound (live offset, in the doc's UNCHANGED-prefix space)
  // on where this call's splice(s) began, or null if no chunk's runs changed this
  // call (mark-only op — nothing to re-resolve).
  readonly splicedFrom: number | null;
}

export interface IncrementalMarkIndex extends MarkIndex {
  sync(newDoc: Doc, opts: MarkIndexSyncOpts): void;
}

// Mutable twin of ResolvedMark — the incremental index owns these objects and
// updates s/e in place.
interface Mutable { op: MarkOp; s: number; e: number }

const resolveAll = (doc: Doc): Mutable[] =>
  doc.markOps.map((op) => ({ op, s: resolveAnchor(doc, op.start), e: resolveAnchor(doc, op.end) }));

export const createIncrementalMarkIndex = (doc: Doc): IncrementalMarkIndex => {
  let resolved: Mutable[] = resolveAll(doc);

  // Identical fold to buildMarkIndex's attrsAt (same order, same tie-break) — kept
  // in sync deliberately rather than shared via a helper closure, so each stays a
  // plain, directly-readable loop over its own current `resolved`.
  const attrsAt = (offset: number): Attrs => {
    const winner = new Map<string, MarkOp>();
    for (const m of resolved) {
      if (offset < m.s || offset >= m.e) continue;
      const cur = winner.get(m.op.type);
      if (cur === undefined || pidCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
    }
    const out: Record<string, unknown> = {};
    for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
    return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
  };

  // No ordering oracle to match (same as buildMarkIndex's `overlap`) — a linear
  // filter, not a sorted-array range query. `resolved` needs no separate sorted
  // view for this.
  const overlap = (lo: number, hi: number): readonly ResolvedMark[] =>
    resolved.filter((m) => m.s < hi && m.e > lo);

  const sync = (newDoc: Doc, opts: MarkIndexSyncOpts): void => {
    if (opts.splicedFrom !== null) {
      const o = opts.splicedFrom;
      // s and e are independent anchors (a mark can straddle `o` with s < o <= e,
      // e.g. any mark whose span crosses the edit point), so each gets its own
      // independent check — cheap numeric comparisons for every mark (O(n)), but
      // the EXPENSIVE part (resolveAnchor's tree lookup) only runs for the
      // boundaries that actually qualify.
      for (const m of resolved) {
        if (m.s >= o) m.s = resolveAnchor(newDoc, m.op.start);
        if (m.e >= o) m.e = resolveAnchor(newDoc, m.op.end);
      }
    }
    for (const op of opts.newOps) {
      resolved.push({ op, s: resolveAnchor(newDoc, op.start), e: resolveAnchor(newDoc, op.end) }); // append order preserved (LWW tie-break contract)
    }
  };

  return Object.freeze({ attrsAt, overlap, sync });
};
