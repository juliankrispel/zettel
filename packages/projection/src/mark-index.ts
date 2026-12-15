import {
  resolveAnchor, stampCompare, EMPTY_ATTRS, retiredSet, isLiveClaim, serializePositionId,
  type Attrs, type Doc, type MarkOp, type AnchorRef,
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
  // winner when stampCompare(op.id, cur.id) > 0, so on a tie (equal stamps — should not happen with
  // well-formed unique ids, but the oracle's behavior is defined regardless) the FIRST op
  // encountered in doc.markOps order wins. Folding in this same order reproduces that exactly;
  // folding in a re-sorted order (e.g. by start offset) can pick a different winner on ties.
  // Retirement is resolved ONCE, here — an op that is not a live claim (retired by
  // name, or a retirement itself) never enters the index at all. Both `attrsAt` and `overlap`
  // inherit that exclusion, which is what lets `foldAttrsAt` stay retirement-unaware and keeps
  // this index's fold provably identical to attributesAt's.
  const retired = retiredSet(doc.markOps);
  const resolved: ResolvedMark[] = doc.markOps.filter((op) => isLiveClaim(op, retired)).map((op) => ({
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
      if (cur === undefined || stampCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
    }
    const out: Record<string, unknown> = {};
    for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
    return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
  };

  const overlap = (lo: number, hi: number): readonly ResolvedMark[] =>
    byStart.filter((m) => m.s < hi && m.e > lo);

  return Object.freeze({ attrsAt, overlap });
};

// ---- Position-indexed mark structure ----------------------------------------------
//
// The projector's production mark index. It supersedes an earlier "incremental"
// index (since removed) that re-resolved every cached
// boundary >= a splice's lower bound on EVERY sync — O(marks-past-the-edit),
// unbounded for an edit near the front of a large, mark-dense doc. This structure
// instead indexes marks by their start/end anchor's DOCUMENT-ORDER position rather
// than a resolved offset, which is why it needs NO update at all on a splice:
//
//   Document order of ids already in the doc is STABLE under a splice — an
//   insert only ADDS ids, it never reorders two ids that already existed
//   relative to each other. So a sorted-by-document-order array of
//   marks needs no re-sort, ever, on any splice: the only marks this structure
//   ever inserts are newly APPENDED markOps (doc.markOps is append-only —
//   add/removeMark, turnInto, indent), a few by binary search each, many
//   (a paste, a fresh index) in one merge (`indexOps`).
//
// Two sorted arrays are kept: `byStart` (ordered by `op.start.ref`'s document
// position) and `byEnd` (ordered by `op.end.ref`'s) — so `overlap(lo,hi)` can
// bound BOTH ends of the query interval instead of only one:
//   - byStart's PREFIX up to the first start-key > hi bounds "start could be < hi".
//   - byEnd's SUFFIX from the first end-key >= lo bounds "end could be > lo".
// The true overlap set is the intersection of those two candidate sets. This
// index is an AUGMENTED INTERVAL TREE: a `max`-of-`endRank`
// segment tree over `byStart` order (each mark's `endRank` = its index in
// `byEnd`, i.e. its full-space end position). `overlap` upper-bounds `hiRank` on
// `byStart` and lower-bounds `loEndRank` on `byEnd` (two O(log marks) `offsetOf`
// searches), then descends the segment tree reporting exactly the leaves in
// `[0, hiRank)` whose `endRank >= loEndRank` — pruning any subtree whose max end
// falls short. That is O(log marks + k), k = reported candidates: no per-candidate
// and no per-node resolve, only the two boundary searches and one exact `[s,e)`
// filter per reported hit. It supersedes an earlier two-sorted-arrays design that
// walked whichever candidate set was smaller — O(min(|prefix|,|suffix|)) resolves,
// still linear in a doc of many small non-overlapping marks straddling one bound.
//
// The ranks are SPLICE-STABLE: `endRank`/the segment tree are a pure function of
// document order, which a splice never perturbs, so a splice pass
// (empty `newOps`) leaves the tree valid and untouched. Only a mark-ADD dirties
// it, triggering one O(marks) `rebuild()` — offset-free, integer ranks only — on
// the next `overlap`. Mark-adds are the rare keystroke class; the frequent splices
// pay nothing. (Route-B escalation to a balanced BST with O(log) insertion is left
// on the table should the static rebuild's GC on mark-add ever miss.)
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
  const at = doc.store.offsetOf(ref); // LIVE offset for a live id, collapse-point for a dead one — either way, document-order-preserving
  return at ?? Number.POSITIVE_INFINITY; // foreign ref (defensive, unreachable for an in-doc anchor) -> sorts last, matching resolveAnchor's own fallback
};

// `seq` = index in doc.markOps at insertion time (append order) — the LWW
// fold-order tie-break key `foldAttrsAt` restores before folding (see below).
// `endRank` = this entry's index in `byEnd` (document-order rank of its END
// anchor), assigned on each rebuild. Splice-stable between mark-adds (document
// order is stable under splice); mutated in place on rebuild to avoid a
// per-rebuild Map alloc.
interface MarkEntry { readonly op: MarkOp; readonly seq: number; endRank: number }

// Binary-search insertion into a document-order-sorted array. `keyOf` picks
// which anchor (start or end) this particular array is sorted by. O(log
// arr.length) comparisons, each an `orderKey` call (O(log n)); the `splice`
// itself is O(arr.length) element moves. That insert cost is NOT O(log n) —
// it's the honest tradeoff of a plain array over a balanced tree (see the
// header comment) — but it is paid only when a few mark ops are added
// (formatting ops), never on a splice (text edits); many at once go through
// `mergeSorted` instead.
//
// An entry goes after every anchor that precedes its own in DOCUMENT order, not merely every
// anchor with an equal or smaller `orderKey`: dead anchors share their collapse point, and a
// revive or an insert between them later separates them. Placed in arrival order, a tie that
// arrived against document order would leave the array unsorted once it splits, and `overlap`'s
// binary searches would cut a mark out. Document order never changes, and `orderKey` never
// decreases along it, so an array in document order stays sorted by `orderKey` through every
// splice: a tie splitting, anchors dying into one, or text inserted between them.
const insertSorted = (doc: Doc, arr: MarkEntry[], entry: MarkEntry, keyOf: (op: MarkOp) => AnchorRef): void => {
  const ref = keyOf(entry.op);
  const target = orderKey(doc, ref);
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const other = keyOf(arr[mid]!.op);
    const k = orderKey(doc, other);
    if (k < target || (k === target && !follows(doc, ref, other))) lo = mid + 1; else hi = mid;
  }
  arr.splice(lo, 0, entry);
};

// `arr` and `added` as one document-order array, in the order `insertSorted` would give them one
// at a time: each entry's anchor position looked up once, the added entries sorted, then merged
// in. By `orderKey`; on a tie, by document order (`follows`); otherwise the earlier arrival first
// (the sort is stable, and the merge takes a held entry before an added one).
const mergeSorted = (doc: Doc, arr: readonly MarkEntry[], added: readonly MarkEntry[], keyOf: (op: MarkOp) => AnchorRef): MarkEntry[] => {
  type Keyed = { readonly entry: MarkEntry; readonly ref: AnchorRef; readonly key: number };
  const keyed = (entry: MarkEntry): Keyed => { const ref = keyOf(entry.op); return { entry, ref, key: orderKey(doc, ref) }; };
  const cmp = (a: Keyed, b: Keyed): number =>
    a.key !== b.key ? (a.key < b.key ? -1 : 1) : follows(doc, a.ref, b.ref) ? -1 : follows(doc, b.ref, a.ref) ? 1 : 0;
  const held = arr.map(keyed);
  const fresh = added.map(keyed).sort(cmp);
  const out: MarkEntry[] = [];
  for (let i = 0, j = 0; i < held.length || j < fresh.length;)
    out.push(j === fresh.length || (i < held.length && cmp(held[i]!, fresh[j]!) <= 0) ? held[i++]!.entry : fresh[j++]!.entry);
  return out;
};

// Whether `b` comes after `a` in document order, for two anchors that tie on `orderKey`. A live
// id is the last of its tie (a dead id after it collapses one further on), so only two dead ids
// need a walk: from `a` over the dead runs to the first live position. Sentinels and foreign refs
// keep arrival order: they tie forever.
const follows = (doc: Doc, a: AnchorRef, b: AnchorRef): boolean => {
  if (typeof a === "string" || typeof b === "string" || doc.store.offsetOf(a) === null) return false;
  if (!doc.store.isDeleted(a)) return false;
  if (!doc.store.isDeleted(b)) return true;
  let first = true;
  for (const r of doc.store.runsFrom(a)) {
    if (!first && r.deleted !== true) return false;
    if (r.kind === "text") {
      const at = r.startId.peer === b.peer ? b.counter - r.startId.counter : -1;
      if (at >= 0 && at < r.text.length) return !first || at > a.counter - r.startId.counter;
    } else if (!first && r.id.peer === b.peer && r.id.counter === b.counter) return true;
    first = false;
  }
  return false;
};

// First index i in a document-order-sorted array with keyAt(arr[i]) >= target.
const lowerBoundIdx = (arr: readonly MarkEntry[], keyAt: (entry: MarkEntry) => number, target: number): number => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keyAt(arr[mid]!) < target) lo = mid + 1; else hi = mid;
  }
  return lo;
};

// First index i in a document-order-sorted array with keyAt(arr[i]) > target.
const upperBoundIdx = (arr: readonly MarkEntry[], keyAt: (entry: MarkEntry) => number, target: number): number => {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keyAt(arr[mid]!) <= target) lo = mid + 1; else hi = mid;
  }
  return lo;
};

// Folds an already-gathered (small) mark list into the winning Attrs at one
// offset — the IDENTICAL algorithm to attributesAt/buildMarkIndex's attrsAt
// (same half-open [s,e) test, same `stampCompare(op.id, cur.id) > 0` LWW
// tie-break). Exported so the projector can call it once per DIRTY CHUNK's
// `overlap()` result and reuse that same small list for every character offset
// in the chunk, instead of re-querying the index (binary search + resolve) per
// offset — THAT reuse is the actual O(log marks + overlap)-per-CHUNK win (see
// projector.ts's `buildChunkItems`), not merely the binary search itself.
// CALLER CONTRACT: `marks` must be in doc.markOps order — this is what makes
// the tie-break match the oracle (folding in a re-sorted order
// can pick a different winner on an id tie). `overlap()` below guarantees this
// by construction (it sorts its result by `seq` before returning), so any
// caller that passes it straight through gets the contract for free.
export const foldAttrsAt = (marks: readonly ResolvedMark[], offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const m of marks) {
    if (offset < m.s || offset >= m.e) continue; // half-open [s, e)
    const cur = winner.get(m.op.type);
    if (cur === undefined || stampCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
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
  let byStart: MarkEntry[] = [];
  let byEnd: MarkEntry[] = [];
  let seq = 0;
  let currentDoc = doc;
  // The grow-only retired set. Consulted at QUERY time rather than filtered at insert
  // time, because a retirement may arrive on EITHER side of the op it names — an out-of-order
  // delivery must converge to the same reading, which is the whole point of a set with no clock
  // and no comparison in it.
  const retired = new Set<string>();

  // ---- rank-keyed augmented interval tree --------------------------
  // Projector-local, mutable, NOT retained per version. The mark index (and its
  // interval tree) is projector closure state, rebuilt via `addOps`, never part
  // of a retained `Doc` version. So the immutability property's id-space reads do
  // not (and need not) read through it — that rider is vacuous here, and
  // documented as vacuous on purpose: whoever later makes this structure
  // persistent across versions re-activates the rider and must extend the
  // immutability gate to read through it.
  let dirty = true;            // rebuild the rank/segment tree lazily on the next overlap after a mark-add
  let seg = new Int32Array(0); // heap-indexed segment tree over byStart order; leaf i = byStart[i].endRank, internal = max
  let segSize = 0;             // number of leaves rounded up to a power of two

  // Rebuild the end-rank of every entry and the max-end-rank segment tree over
  // byStart order. O(marks), offset-free (integer ranks only; NO resolveAnchor).
  // Called lazily from overlap() when `dirty` (i.e. after a mark-add). Splices never
  // dirty it: document order — hence every byEnd index / rank — is stable under a
  // splice, so the tree stays valid until a mark is actually added.
  const rebuild = (): void => {
    for (let r = 0; r < byEnd.length; r++) byEnd[r]!.endRank = r; // end-rank = byEnd index
    const n = byStart.length;
    let size = 1;
    while (size < n) size <<= 1;
    segSize = size;
    seg = new Int32Array(2 * size).fill(-1); // -1 = padding/empty leaf: never satisfies endRank >= loEndRank (>=0)
    for (let i = 0; i < n; i++) seg[size + i] = byStart[i]!.endRank;
    for (let i = size - 1; i >= 1; i--) seg[i] = Math.max(seg[2 * i]!, seg[2 * i + 1]!);
    dirty = false;
  };

  const indexOps = (ops: readonly MarkOp[]): void => {
    const entries: MarkEntry[] = [];
    for (const op of ops) {
      if (op.action === "remove" && op.target !== undefined) {
        retired.add(serializePositionId(op.target)); // a retirement is not a claim — never indexed
        continue;
      }
      entries.push({ op, seq: seq++, endRank: -1 });
    }
    // One binary search each costs ~log2 lookups per entry; a merge costs one per entry held and
    // added. A mark or two (a keystroke) searches; a paste, or a fresh index, merges.
    const total = byStart.length + entries.length;
    if (entries.length * Math.ceil(Math.log2(total + 1)) <= total) {
      for (const entry of entries) {
        insertSorted(currentDoc, byStart, entry, (o) => o.start.ref);
        insertSorted(currentDoc, byEnd, entry, (o) => o.end.ref);
      }
      return;
    }
    byStart = mergeSorted(currentDoc, byStart, entries, (o) => o.start.ref);
    byEnd = mergeSorted(currentDoc, byEnd, entries, (o) => o.end.ref);
  };

  // Each entry's `orderKey` per side, for `currentDoc`, filled as `overlap`'s searches visit them.
  // Positions change only with the document, so a key looked up once serves every query until
  // `addOps` hands over another one: the projector asks one query per chunk it renders, and each
  // would otherwise look up the same anchors again, log2(marks) of them per side.
  const startKeys = new Map<MarkEntry, number>();
  const endKeys = new Map<MarkEntry, number>();
  const memo = (keys: Map<MarkEntry, number>, side: (op: MarkOp) => AnchorRef) => (entry: MarkEntry): number => {
    let k = keys.get(entry);
    if (k === undefined) keys.set(entry, (k = orderKey(currentDoc, side(entry.op))));
    return k;
  };
  const startKey = memo(startKeys, (o) => o.start.ref);
  const endKey = memo(endKeys, (o) => o.end.ref);

  const addOps = (newDoc: Doc, newOps: readonly MarkOp[]): void => {
    if (newDoc !== currentDoc) { startKeys.clear(); endKeys.clear(); }
    currentDoc = newDoc; // resolve the new ops' insertion position, and every future query, against the current doc
    if (newOps.length > 0) { indexOps(newOps); dirty = true; } // a pure splice pass (empty newOps) must NOT dirty the tree
  };
  indexOps(doc.markOps); // seed from whatever the doc already carries (mirrors buildMarkIndex's from-scratch build)

  // Correctness spine — SPACE DISCIPLINE: ranks compare
  // FULL-SPACE (document order, strict — the segment tree / endRank test below),
  // boundaries resolve LIVE-SPACE (the query window — the exact `[s,e)` filter),
  // and boundary ties RESOLVE TOWARD INCLUSION — a superset is safe because the
  // step-4 filter re-tests `[s,e)` exactly and discards non-overlaps; an omission
  // is the bug. The named RED-first regression is a resolved-value inversion at a
  // query boundary (rank order ≠ resolved order at ties). Within a resolved-tie
  // group, `byStart`/`byEnd` are kept in DOCUMENT order (`insertSorted`), and
  // correctness depends on it: inclusion-rounding spans a group only while it
  // ties, and a revive or an insert can split it later. A group held in arrival
  // order would then leave the array unsorted, and the binary searches below
  // would cut a mark out (mark-index-ties.test.ts).

  // report leaves in [0, hiRank) with endRank >= thr; integer-only, prune subtree max < thr. O(log n + k).
  const reportGE = (node: number, nl: number, nr: number, hiRank: number, thr: number, out: MarkEntry[]): void => {
    if (nl >= hiRank || seg[node]! < thr) return;          // out of prefix, or subtree max below threshold
    if (nr - nl === 1) { out.push(byStart[nl]!); return; } // qualifying real leaf (nl < hiRank <= n)
    const mid = (nl + nr) >> 1;
    reportGE(2 * node, nl, mid, hiRank, thr, out);
    reportGE(2 * node + 1, mid, nr, hiRank, thr, out);
  };

  const overlap = (lo: number, hi: number): readonly ResolvedMark[] => {
    if (dirty) rebuild();
    const n = byStart.length;
    if (n === 0) return [];
    // INCLUSION-rounded, full-space boundaries (orderKey = offsetOf collapse-point, monotonic along the
    // sorted arrays and CONSTANT across a resolved-tie group, so a whole tie group lands on one side):
    //   hiRank    : first byStart index whose start could NOT be < hi  => prefix [0,hiRank) = starts that
    //               could be < hi. orderKey(start) <= true start <= orderKey(start)+1, so upper-bounding on
    //               orderKey(start) at hi includes every start truly < hi (superset; step-4 filter cleans).
    //   loEndRank : first byEnd index whose end could exceed lo (orderKey(end) >= lo). endRank >= loEndRank
    //               is the integer test the segment tree runs — pure full-space rank comparison.
    const hiRank = upperBoundIdx(byStart, startKey, hi);
    const loEndRank = lowerBoundIdx(byEnd, endKey, lo);
    const hits: MarkEntry[] = [];
    if (hiRank > 0) reportGE(1, 0, segSize, hiRank, loEndRank, hits);
    const out: (ResolvedMark & { readonly seq: number })[] = [];
    for (const entry of hits) {
      if (retired.has(serializePositionId(entry.op.id))) continue; // retired by name
      const s = resolveAnchor(currentDoc, entry.op.start);
      const e = resolveAnchor(currentDoc, entry.op.end);
      if (s < hi && e > lo) out.push({ op: entry.op, s, e, seq: entry.seq }); // exact filter — contract stays EXACT
    }
    out.sort((a, b) => a.seq - b.seq); // restore doc.markOps order for foldAttrsAt's LWW tie-break contract
    return out.map(({ op, s, e }) => ({ op, s, e })); // strip the internal `seq` — not part of the public ResolvedMark shape
  };

  const attrsAt = (offset: number): Attrs => foldAttrsAt(overlap(offset, offset + 1), offset);

  return Object.freeze({ attrsAt, overlap, addOps });
};
