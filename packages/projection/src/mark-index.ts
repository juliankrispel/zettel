import {
  resolveAnchor, pidCompare, EMPTY_ATTRS, type Attrs, type Doc, type MarkOp, type AnchorRef,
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

// ---- Position-indexed mark structure (Task 8 / design spec Piece 4) -------------
//
// The incremental index above (Task 9 / Mechanism 2) re-resolves every cached
// boundary >= a splice's lower bound on EVERY `sync` — O(marks-past-the-edit),
// unbounded for an edit near the front of a large, mark-dense doc (the exact
// residual this milestone's Piece 4 targets). This structure instead indexes
// marks by their start/end anchor's DOCUMENT-ORDER position rather than a
// resolved offset, which is why it needs NO update at all on a splice:
//
//   Document order of ids already in the doc is STABLE under a splice — an
//   insert only ADDS ids, it never reorders two ids that already existed
//   relative to each other (ADR 006/007). So a sorted-by-document-order array of
//   marks needs no re-sort, ever, on any splice: the only marks this structure
//   ever inserts are newly APPENDED markOps (doc.markOps is append-only —
//   add/removeMark, turnInto, indent), each via one binary search.
//
// Two sorted arrays are kept: `byStart` (ordered by `op.start.ref`'s document
// position) and `byEnd` (ordered by `op.end.ref`'s) — so `overlap(lo,hi)` can
// bound BOTH ends of the query interval instead of only one:
//   - byStart's PREFIX up to the first start >= hi bounds "start could be < hi".
//   - byEnd's SUFFIX from the first end >= lo bounds "end could be > lo".
// The true overlap set is the intersection of those two candidate sets. Rather
// than materialize and intersect both, `overlap` walks whichever candidate set
// is SMALLER and exact-checks the OTHER bound per candidate directly (no set
// lookup needed — the exact resolved value is compared right there). That
// bounds the walk to O(min(|prefix|, |suffix|)) resolutions, which is always a
// safe upper bound on (and in the common case close to) the number of marks
// that actually overlap — never the whole document, unlike the incremental
// index's unbounded re-resolve tail.
//
// [Tradeoff] A fully worst-case-optimal interval-stabbing query is
// O(log n + k) via an augmented interval tree (max-end per subtree, rebalanced
// under insertion). This two-sorted-arrays approach is NOT that in the worst
// case — a doc with many small, non-overlapping marks whose starts all precede
// `hi` (or whose ends all follow `lo`) still costs O(min(|prefix|,|suffix|))
// even though few of them truly overlap. It's the deliberate "correct first,
// don't hand-build a balanced augmented tree under a differential gate"
// tradeoff called out in the task brief; see task-8-report.md for the measured
// complexity and the tree-based alternative this leaves on the table.
//
// [Finding 5] Comparing two ids' document order is `store.offsetOf` — O(log n)
// via the store's ID index (O(1) index lookup + O(leaf) scan on sumTree), NOT a
// linear run-walk. Named `orderKey` below so it's unmistakable in a profile.

// A coarse, always-SAFE stand-in for `resolveAnchor`'s true resolved offset,
// used only to order/bound candidates — never returned as a mark's actual
// [s,e). For a real (non-sentinel) ref, `resolveAnchor` returns exactly
// `offsetOf(ref)` (dead ref, or live ref with a "before"-ish bias) or
// `offsetOf(ref) + 1` (live ref, "after" bias) — so `orderKey <= trueResolved
// <= orderKey + 1` always. For the two sentinels, `resolveAnchor` ignores bias
// entirely: "doc-start" always resolves to exactly 0, "doc-end" always resolves
// to the CURRENT `positionCount(doc)` (both a fixed value at any given
// resolution, but doc-end's value grows over time as the doc grows — which is
// exactly why it can't be given a finite coarse key). `-1` and `+Infinity` are
// chosen so both directions of the safety property still hold in every case
// actually exercised by `overlap` (see the property test's derivation in
// mark-index.test.ts): a "doc-end"-anchored START can never satisfy
// `trueS < hi` for any real chunk boundary (hi is always <= the CURRENT
// positionCount, so trueS = positionCount can never be strictly less), so
// excluding it from every finite-hi candidate window is correct, not merely
// safe; symmetrically for a "doc-start"-anchored END and `trueE > lo`.
const orderKey = (doc: Doc, ref: AnchorRef): number => {
  if (ref === "doc-start") return -1; // before every real id, forever (doc-start never moves)
  if (ref === "doc-end") return Number.POSITIVE_INFINITY; // see header comment: safe because hi never exceeds positionCount
  const at = doc.store.offsetOf(ref); // LIVE offset for a live id, collapse-point for a dead one (ADR 006) — either way, document-order-preserving
  return at ?? Number.POSITIVE_INFINITY; // foreign ref (defensive, unreachable for an in-doc anchor) -> sorts last, matching resolveAnchor's own fallback
};

// `seq` = index in doc.markOps at insertion time (append order) — the LWW
// fold-order tie-break key `foldAttrsAt` restores before folding (see below).
interface MarkEntry { readonly op: MarkOp; readonly seq: number }

// Binary-search insertion into a document-order-sorted array. `keyOf` picks
// which anchor (start or end) this particular array is sorted by. O(log
// arr.length) comparisons, each an `orderKey` call (O(log n)); the `splice`
// itself is O(arr.length) element moves. That insert cost is NOT O(log n) —
// it's the honest tradeoff of a plain array over a balanced tree (see the
// header comment) — but it is paid only when a mark op is actually added
// (formatting ops), never on a splice (text edits), which is the case this
// milestone optimizes for.
const insertSorted = (doc: Doc, arr: MarkEntry[], entry: MarkEntry, keyOf: (op: MarkOp) => AnchorRef): void => {
  const target = orderKey(doc, keyOf(entry.op));
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (orderKey(doc, keyOf(arr[mid]!.op)) <= target) lo = mid + 1; else hi = mid;
  }
  arr.splice(lo, 0, entry);
};

// First index i in a document-order-sorted array with orderKey(keyOf(arr[i])) >= target.
const lowerBoundIdx = (doc: Doc, arr: readonly MarkEntry[], keyOf: (op: MarkOp) => AnchorRef, target: number): number => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (orderKey(doc, keyOf(arr[mid]!.op)) < target) lo = mid + 1; else hi = mid;
  }
  return lo;
};

// Folds an already-gathered (small) mark list into the winning Attrs at one
// offset — the IDENTICAL algorithm to attributesAt/buildMarkIndex's attrsAt
// (same half-open [s,e) test, same `pidCompare(op.id, cur.id) > 0` LWW
// tie-break). Exported so the projector can call it once per DIRTY CHUNK's
// `overlap()` result and reuse that same small list for every character offset
// in the chunk, instead of re-querying the index (binary search + resolve) per
// offset — THAT reuse is the actual O(log marks + overlap)-per-CHUNK win (see
// projector.ts's `buildChunkItems`), not merely the binary search itself.
// CALLER CONTRACT: `marks` must be in doc.markOps order — this is what makes
// the tie-break match the oracle (Task 9's lesson: folding in a re-sorted order
// can pick a different winner on an id tie). `overlap()` below guarantees this
// by construction (it sorts its result by `seq` before returning), so any
// caller that passes it straight through gets the contract for free.
export const foldAttrsAt = (marks: readonly ResolvedMark[], offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const m of marks) {
    if (offset < m.s || offset >= m.e) continue; // half-open [s, e)
    const cur = winner.get(m.op.type);
    if (cur === undefined || pidCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
  }
  const out: Record<string, unknown> = {};
  for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
  return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
};

export interface PositionIndexedMarkIndex extends MarkIndex {
  // Index markOps appended since the last call, in doc.markOps append order
  // (REQUIRED — `seq` is assigned in call order and is the fold's tie-break
  // key; see `foldAttrsAt`). `newDoc` becomes the doc used to resolve every
  // `attrsAt`/`overlap` query until the next `addOps` call. Splices need NO
  // call here at all in principle (see the header comment for why document
  // order survives them untouched) — the projector still calls this every
  // `project()` pass (with `newOps` possibly empty) purely to hand over the
  // current `doc` for resolution.
  addOps(newDoc: Doc, newOps: readonly MarkOp[]): void;
}

export const createPositionIndexedMarkIndex = (doc: Doc): PositionIndexedMarkIndex => {
  const byStart: MarkEntry[] = [];
  const byEnd: MarkEntry[] = [];
  let seq = 0;
  let currentDoc = doc;

  const indexOps = (ops: readonly MarkOp[]): void => {
    for (const op of ops) {
      const entry: MarkEntry = { op, seq: seq++ };
      insertSorted(currentDoc, byStart, entry, (o) => o.start.ref);
      insertSorted(currentDoc, byEnd, entry, (o) => o.end.ref);
    }
  };

  const addOps = (newDoc: Doc, newOps: readonly MarkOp[]): void => {
    currentDoc = newDoc; // resolve the new ops' insertion position, and every future query, against the current doc
    indexOps(newOps);
  };
  indexOps(doc.markOps); // seed from whatever the doc already carries (mirrors buildMarkIndex's from-scratch build)

  // See the header comment: candidates = byStart's prefix (start-key < hi)
  // intersected with byEnd's suffix (end-key >= lo); walk whichever candidate
  // set is smaller, exact-checking the OTHER bound per candidate via
  // `resolveAnchor` — the real bias/sentinel/live-vs-dead logic (`orderKey` is
  // only ever a coarse, provably-safe pre-filter, off by at most the anchor's
  // own +1 bias — see `orderKey`'s header comment).
  const overlap = (lo: number, hi: number): readonly ResolvedMark[] => {
    const hiIdx = lowerBoundIdx(currentDoc, byStart, (o) => o.start.ref, hi); // byStart[0..hiIdx): start-key < hi
    const loIdx = lowerBoundIdx(currentDoc, byEnd, (o) => o.end.ref, lo);     // byEnd[loIdx..): end-key >= lo
    const out: (ResolvedMark & { readonly seq: number })[] = [];
    if (hiIdx <= byEnd.length - loIdx) {
      for (let i = 0; i < hiIdx; i++) {
        const { op, seq: s0 } = byStart[i]!;
        const s = resolveAnchor(currentDoc, op.start);
        if (s >= hi) continue; // coarse false positive (see orderKey) — exact check rejects it
        const e = resolveAnchor(currentDoc, op.end);
        if (e > lo) out.push({ op, s, e, seq: s0 });
      }
    } else {
      for (let i = loIdx; i < byEnd.length; i++) {
        const { op, seq: s0 } = byEnd[i]!;
        const e = resolveAnchor(currentDoc, op.end);
        if (e <= lo) continue;
        const s = resolveAnchor(currentDoc, op.start);
        if (s < hi) out.push({ op, s, e, seq: s0 });
      }
    }
    out.sort((a, b) => a.seq - b.seq); // restore doc.markOps order for foldAttrsAt's LWW tie-break contract
    return out.map(({ op, s, e }) => ({ op, s, e })); // strip the internal `seq` — not part of the public ResolvedMark shape
  };

  const attrsAt = (offset: number): Attrs => foldAttrsAt(overlap(offset, offset + 1), offset);

  return Object.freeze({ attrsAt, overlap, addOps });
};
