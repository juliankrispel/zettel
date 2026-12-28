import { EMPTY_ATTRS, attrsEqual, type Attrs } from "./attrs.js";
import type { Anchor } from "./anchor.js";
import { emptyIdMap, idMapFromEntries, type IdMap } from "./id-hamt.js";
import { pidEquals, serializePositionId, stampCompare, type PositionId, type Stamp } from "./ids.js";
import type { MarkOp, MarkOpId } from "./marks.js";
import type { Run } from "./runs.js";
import type { RunStore } from "./store.js";

// ── Public types ─────────────────────────────────────────────────────────────

/** One live claim with its anchors resolved to half-open live offsets `[start, end)`. */
export interface ResolvedMark {
  readonly op: MarkOp;
  readonly start: number;
  readonly end: number;
}

/** One maximal contiguous uniform-attribute slice `[from, to)` within a `MarkSlice`. */
export interface AttrSlice {
  readonly from: number;
  readonly to: number;
  readonly attrs: Attrs;
}

/** Effective (mark-resolved) identity and structure of one live block marker. */
export interface BlockInfo {
  readonly markerId: PositionId;
  readonly off: number;
  readonly type: string;
  readonly parent: PositionId | "root";
}

/** Resolved, immutable window over every live claim overlapping `[lo, hi)`.
 *  Folds locally with zero further `RunStore` lookups. */
export interface MarkSlice {
  /** Live claims overlapping `[lo, hi)` (where `end > start`), in append (`seq`) order. */
  readonly marks: readonly ResolvedMark[];
  /** Effective frozen `Attrs` at live `offset` within `[lo, hi)`. */
  attrsAt(offset: number): Attrs;
  /** Winning live `MarkOp` (add or key-form remove) of `type` at `offset`, or `undefined`. */
  winnerAt(offset: number, type: string): MarkOp | undefined;
  /** Next mark start/end boundary strictly inside `(offset, limit)`, or `limit` if uniform. */
  nextEdge(offset: number, limit: number): number;
  /** Maximal contiguous uniform-`Attrs` slices partitioning `[max(from, lo), min(to, hi))`. */
  slices(from: number, to: number): Iterable<AttrSlice>;
}

/** Immutable, persistent backend for a document's marks, marker structural claims, and live child
 *  counts. Holds no reference to `RunStore`: resolution-dependent reads and `add` receive `store`
 *  explicitly so pure text splices reuse `doc.marks` by reference in O(1). */
export interface MarkStore {
  /** Count of accepted `MarkOp`s in the append-only log (retirements and retired ops included). */
  readonly size: number;
  /** O(1). True iff a `MarkOp` with `id`'s `(peer, counter)` is held (clock ignored). */
  has(id: PositionId): boolean;
  /** Append and index `op`. Idempotent by `(op.id.peer, op.id.counter)`: returns `this` when
   *  already held. Order-free retirement when `action === "remove" && target !== undefined`. */
  add(store: RunStore, op: MarkOp): MarkStore;
  /** Mirror a placed splice's marker insertions and liveness flips (LWW via `stampCompare`).
   *  Returns `this` in O(1) on pure text splices (no marker inserted, no tracked marker touched). */
  applySplice(
    deleteIds: readonly PositionId[],
    reviveIds: readonly PositionId[],
    livenessId: Stamp | undefined,
    inserted: readonly Run[],
  ): MarkStore;
  /** Effective frozen `Attrs` at live `offset` over half-open `[start, end)`. */
  attrsAt(store: RunStore, offset: number): Attrs;
  /** Winning live `MarkOp` (add or key-form remove) of `type` at live `offset`, or `undefined`. */
  winnerAt(store: RunStore, offset: number, type: string): MarkOp | undefined;
  /** Effective live `BlockInfo` for `markerId`, or `null` for unknown, non-marker, or deleted id. */
  block(store: RunStore, markerId: PositionId): BlockInfo | null;
  /** True iff `parentId` is a live marker with at least one live effective child block. */
  hasChildren(store: RunStore, parentId: PositionId): boolean;
  /** Resolve live claims overlapping `[lo, hi)` once. Omit `lo`/`hi` for `[0, store.liveLength())`.
   *  An optional pass-local `anchorCache` lets multi-chunk callers (such as `projector`) avoid
   *  resolving the same anchor against the same immutable `store` more than once per pass. */
  slice(store: RunStore, lo?: number, hi?: number, anchorCache?: Map<Anchor, number>): MarkSlice;
  /** Verified multi-step op-log delta in append order: `[]` when same log (`prev === this` or
   *  marker-only splice), `O(delta)` when `prev` is a verified ancestor, `null` when foreign. */
  opsSince(prev: MarkStore): readonly MarkOp[] | null;
  /** Every held `MarkOp` in append order (retirements and retired ops included).
   *  Fenced whole-record door: callers in keypress-reachable directories must not call this. */
  ops(): Iterable<MarkOp>;
}

/** Factory signature shared by production `markStore` and reference oracle `arrayMarkStore`. */
export type MarkStoreFactory = (store: RunStore, ops?: readonly MarkOp[]) => MarkStore;

// ── Shared LWW fold & MarkSlice builder ──────────────────────────────────────

/** Resolve one anchor against a `RunStore` directly (identical to `anchor.ts:resolveAnchor`). */
export const resolveAnchorInStore = (store: RunStore, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return store.liveLength();
  const o = store.offsetOf(a.ref);
  if (o === null) return store.liveLength();
  return a.bias === "after" && !store.isDeleted(a.ref) ? o + 1 : o;
};

/** Canonical LWW fold over a `seq`-ordered `ResolvedMark` slice at one live `offset`. */
export const foldAttrsAt = (marks: readonly ResolvedMark[], offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const m of marks) {
    if (offset < m.start || offset >= m.end) continue;
    const cur = winner.get(m.op.type);
    if (cur === undefined || stampCompare(m.op.id, cur.id) > 0) winner.set(m.op.type, m.op);
  }
  const out: Record<string, unknown> = {};
  for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
  return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
};

/** Canonical winning live `MarkOp` of `type` at one live `offset` over a `seq`-ordered slice. */
export const winningClaimAt = (marks: readonly ResolvedMark[], offset: number, type: string): MarkOp | undefined => {
  let winner: MarkOp | undefined;
  for (const m of marks) {
    if (m.op.type !== type || offset < m.start || offset >= m.end) continue;
    if (winner === undefined || stampCompare(m.op.id, winner.id) > 0) winner = m.op;
  }
  return winner;
};

export const makeMarkSlice = (marks: readonly ResolvedMark[], lo: number, hi: number): MarkSlice => {
  const frozen = Object.freeze(marks);
  const attrsAt = (offset: number): Attrs => foldAttrsAt(frozen, offset);
  const winnerAt = (offset: number, type: string): MarkOp | undefined => winningClaimAt(frozen, offset, type);
  const nextEdge = (offset: number, limit: number): number => {
    let next = limit;
    for (const m of frozen) {
      if (m.start > offset && m.start < next) next = m.start;
      if (m.end > offset && m.end < next) next = m.end;
    }
    return next;
  };
  const slices = function* (from: number, to: number): Generator<AttrSlice> {
    let at = Math.max(from, lo);
    const end = Math.min(to, hi);
    if (at >= end) return;
    let runFrom = at;
    let runTo = nextEdge(at, end);
    let runAttrs = attrsAt(at);
    at = runTo;
    while (at < end) {
      const next = nextEdge(at, end);
      const attrs = attrsAt(at);
      if (attrsEqual(attrs, runAttrs)) {
        runTo = next;
      } else {
        yield { from: runFrom, to: runTo, attrs: runAttrs };
        runFrom = at;
        runTo = next;
        runAttrs = attrs;
      }
      at = next;
    }
    yield { from: runFrom, to: runTo, attrs: runAttrs };
  };
  return Object.freeze({ marks: frozen, attrsAt, winnerAt, nextEdge, slices });
};

const EMPTY_SLICE: MarkSlice = makeMarkSlice([], 0, 0);

// ── Test-only visit counter ──────────────────────────────────────────────────

let markTreeVisits = 0;
export const debugMarkTreeVisits = (): number => markTreeVisits;
export const debugResetMarkTreeVisits = (): void => { markTreeVisits = 0; };

// ── Persistent 32-way append-only op log ─────────────────────────────────────
//
// Every append copies only the root-to-rightmost-leaf path (<= 4 arrays of <= 32 slots even at
// 1,000,000 ops). Completed left siblings are never touched, so verifying whether `prev` is an
// ancestor of `this` checks only pointer equality along `prev`'s rightmost spine — O(log_32 m),
// zero retained predecessor stores.

const LOG_SHIFT = 5;
const LOG_WIDTH = 1 << LOG_SHIFT; // 32
const LOG_MASK = LOG_WIDTH - 1;

type LogLeaf = readonly MarkOp[];
type LogBranch = readonly LogNode[];
type LogNode = LogLeaf | LogBranch;

interface OpLog {
  readonly root: LogNode | null;
  readonly depth: number; // 0 => root is LogLeaf (<= 32 ops); d => capacity 32^(d+1)
  readonly size: number;
}

const EMPTY_LOG: OpLog = Object.freeze({ root: null, depth: 0, size: 0 });

const logPushNode = (node: LogNode | null, depth: number, index: number, op: MarkOp): LogNode => {
  if (depth === 0) {
    const leaf = (node as LogLeaf | null) ?? [];
    return Object.freeze([...leaf, op]);
  }
  const branch = (node as LogBranch | null) ?? [];
  const slot = (index >>> (depth * LOG_SHIFT)) & LOG_MASK;
  const child = slot < branch.length ? branch[slot]! : null;
  const nextChild = logPushNode(child, depth - 1, index, op);
  const next = branch.slice();
  next[slot] = nextChild;
  return Object.freeze(next);
};

const logPush = (log: OpLog, op: MarkOp): OpLog => {
  const cap = 1 << ((log.depth + 1) * LOG_SHIFT);
  // Note: bitwise shift overflows at depth >= 6 (32^7 > 2^31); safe up to 32^6 = 1B ops using Math.pow if needed.
  const full = log.depth < 5 ? log.size === cap : log.size === LOG_WIDTH ** (log.depth + 1);
  if (full) {
    const depth = log.depth + 1;
    const root: LogBranch = Object.freeze([log.root!, logPushNode(null, depth - 1, log.size, op)]);
    return Object.freeze({ root, depth, size: log.size + 1 });
  }
  return Object.freeze({
    root: logPushNode(log.root, log.depth, log.size, op),
    depth: log.depth,
    size: log.size + 1,
  });
};

const logGet = (log: OpLog, index: number): MarkOp => {
  let node: LogNode = log.root!;
  for (let d = log.depth; d > 0; d--) {
    node = (node as LogBranch)[(index >>> (d * LOG_SHIFT)) & LOG_MASK]!;
  }
  return (node as LogLeaf)[index & LOG_MASK]!;
};

function* walkLog(node: LogNode | null, depth: number): Generator<MarkOp> {
  if (node === null) return;
  if (depth === 0) {
    for (const op of node as LogLeaf) yield op;
    return;
  }
  for (const child of node as LogBranch) yield* walkLog(child, depth - 1);
}

/** True iff `prev` is an exact structural prefix ancestor of `cur`. O(32 · log_32 m) pointer checks. */
const logIsPrefix = (prev: OpLog, cur: OpLog): boolean => {
  if (prev.size > cur.size) return false;
  if (prev.size === 0) return true;
  if (prev.size === cur.size) return prev.root === cur.root;
  // Descend `cur` down to `prev.depth` along child 0 (where `prev`'s whole range [0, prev.size) lives).
  let curNode: LogNode = cur.root!;
  for (let d = cur.depth; d > prev.depth; d--) curNode = (curNode as LogBranch)[0]!;
  let prevNode: LogNode = prev.root!;
  const last = prev.size - 1;
  for (let d = prev.depth; d > 0; d--) {
    const pb = prevNode as LogBranch;
    const cb = curNode as LogBranch;
    const slot = (last >>> (d * LOG_SHIFT)) & LOG_MASK;
    for (let i = 0; i < slot; i++) if (pb[i] !== cb[i]) return false;
    prevNode = pb[slot]!;
    curNode = cb[slot]!;
  }
  const pl = prevNode as LogLeaf;
  const cl = curNode as LogLeaf;
  const lastSlot = last & LOG_MASK;
  for (let i = 0; i <= lastSlot; i++) if (pl[i] !== cl[i]) return false;
  return true;
};

const logRange = (log: OpLog, from: number): readonly MarkOp[] => {
  const out: MarkOp[] = [];
  for (let i = from; i < log.size; i++) out.push(logGet(log, i));
  return out;
};

// ── Persistent maxEndAnchor-augmented AVL interval tree ──────────────────────
//
// Ordered strictly by `(anchorOrder(store, op.start), seq)` — a total order that is 100%
// invariant under every splice, because `RunStore.fullOffsetOf` preserves the relative document
// order of all existing positions (tombstones included). Each node carries `maxEnd`: the
// rightmost `op.end` anchor in its subtree by `anchorOrder`, which is likewise splice-invariant.
//
// Since `resolveAnchorInStore(store, a)` is monotonically non-decreasing with `anchorOrder(store, a)`,
// `overlap(store, lo, hi)` prunes:
//   - entire subtree when `resolveAnchorInStore(store, node.maxEnd) <= lo`
//   - right subtree  when `resolveAnchorInStore(store, node.entry.op.start) >= hi`

interface TreeEntry {
  readonly op: MarkOp;
  readonly seq: number;
  readonly key: string;
}

interface IntervalNode {
  readonly entry: TreeEntry;
  readonly left: IntervalNode | null;
  readonly right: IntervalNode | null;
  readonly height: number;
  readonly maxEnd: Anchor;
}

/** Strict, tie-free, splice-order-preserving numeric order key for an anchor in `store`. */
const anchorOrder = (store: RunStore, a: Anchor, cache: Map<Anchor, number>): number => {
  let v = cache.get(a);
  if (v !== undefined) return v;
  if (a.ref === "doc-start") v = -1;
  else if (a.ref === "doc-end") v = Number.POSITIVE_INFINITY;
  else {
    const f = store.fullOffsetOf(a.ref);
    v = f === null ? Number.POSITIVE_INFINITY : f * 2 + (a.bias === "after" ? 1 : 0);
  }
  cache.set(a, v);
  return v;
};

const hasForeignAnchor = (store: RunStore, op: MarkOp): boolean =>
  (typeof op.start.ref === "object" && store.fullOffsetOf(op.start.ref) === null) ||
  (typeof op.end.ref === "object" && store.fullOffsetOf(op.end.ref) === null);

const heightOf = (n: IntervalNode | null): number => (n === null ? 0 : n.height);

const maxAnchor = (store: RunStore, a: Anchor, b: Anchor, cache: Map<Anchor, number>): Anchor =>
  anchorOrder(store, a, cache) >= anchorOrder(store, b, cache) ? a : b;

const makeNode = (
  store: RunStore,
  left: IntervalNode | null,
  entry: TreeEntry,
  right: IntervalNode | null,
  cache: Map<Anchor, number>,
): IntervalNode => {
  let maxEnd = entry.op.end;
  if (left !== null) maxEnd = maxAnchor(store, maxEnd, left.maxEnd, cache);
  if (right !== null) maxEnd = maxAnchor(store, maxEnd, right.maxEnd, cache);
  return Object.freeze({
    entry,
    left,
    right,
    height: 1 + Math.max(heightOf(left), heightOf(right)),
    maxEnd,
  });
};

const rotateRight = (store: RunStore, y: IntervalNode, cache: Map<Anchor, number>): IntervalNode => {
  const x = y.left!;
  return makeNode(store, x.left, x.entry, makeNode(store, x.right, y.entry, y.right, cache), cache);
};

const rotateLeft = (store: RunStore, x: IntervalNode, cache: Map<Anchor, number>): IntervalNode => {
  const y = x.right!;
  return makeNode(store, makeNode(store, x.left, x.entry, y.left, cache), y.entry, y.right, cache);
};

const rebalance = (store: RunStore, node: IntervalNode, cache: Map<Anchor, number>): IntervalNode => {
  const bf = heightOf(node.left) - heightOf(node.right);
  if (bf > 1) {
    const left = node.left!;
    if (heightOf(left.left) < heightOf(left.right)) {
      return rotateRight(store, makeNode(store, rotateLeft(store, left, cache), node.entry, node.right, cache), cache);
    }
    return rotateRight(store, node, cache);
  }
  if (bf < -1) {
    const right = node.right!;
    if (heightOf(right.right) < heightOf(right.left)) {
      return rotateLeft(store, makeNode(store, node.left, node.entry, rotateRight(store, right, cache), cache), cache);
    }
    return rotateLeft(store, node, cache);
  }
  return node;
};

const cmpEntry = (store: RunStore, a: TreeEntry, b: TreeEntry, cache: Map<Anchor, number>): number => {
  const oa = anchorOrder(store, a.op.start, cache);
  const ob = anchorOrder(store, b.op.start, cache);
  return oa !== ob ? (oa < ob ? -1 : 1) : a.seq - b.seq;
};

const avlInsert = (store: RunStore, node: IntervalNode | null, entry: TreeEntry, cache: Map<Anchor, number>): IntervalNode => {
  if (node === null) return makeNode(store, null, entry, null, cache);
  const c = cmpEntry(store, entry, node.entry, cache);
  if (c < 0) return rebalance(store, makeNode(store, avlInsert(store, node.left, entry, cache), node.entry, node.right, cache), cache);
  if (c > 0) return rebalance(store, makeNode(store, node.left, node.entry, avlInsert(store, node.right, entry, cache), cache), cache);
  return node;
};

const extractMin = (store: RunStore, node: IntervalNode, cache: Map<Anchor, number>): { readonly min: TreeEntry; readonly rest: IntervalNode | null } => {
  if (node.left === null) return { min: node.entry, rest: node.right };
  const sub = extractMin(store, node.left, cache);
  return { min: sub.min, rest: rebalance(store, makeNode(store, sub.rest, node.entry, node.right, cache), cache) };
};

const avlRemove = (store: RunStore, node: IntervalNode | null, target: TreeEntry, cache: Map<Anchor, number>): IntervalNode | null => {
  if (node === null) return null;
  const c = cmpEntry(store, target, node.entry, cache);
  if (c < 0) {
    const left = avlRemove(store, node.left, target, cache);
    return left === node.left ? node : rebalance(store, makeNode(store, left, node.entry, node.right, cache), cache);
  }
  if (c > 0) {
    const right = avlRemove(store, node.right, target, cache);
    return right === node.right ? node : rebalance(store, makeNode(store, node.left, node.entry, right, cache), cache);
  }
  if (node.left === null) return node.right;
  if (node.right === null) return node.left;
  const { min, rest } = extractMin(store, node.right, cache);
  return rebalance(store, makeNode(store, node.left, min, rest, cache), cache);
};

const avlOverlap = (
  store: RunStore,
  node: IntervalNode | null,
  lo: number,
  hi: number,
  resolved: Map<Anchor, number>,
  out: (ResolvedMark & { readonly seq: number })[],
): void => {
  if (node === null) return;
  markTreeVisits++;
  const at = (a: Anchor): number => {
    let v = resolved.get(a);
    if (v === undefined) resolved.set(a, (v = resolveAnchorInStore(store, a)));
    return v;
  };
  if (at(node.maxEnd) <= lo) return;
  avlOverlap(store, node.left, lo, hi, resolved, out);
  const s = at(node.entry.op.start);
  if (s >= hi) return;
  const e = at(node.entry.op.end);
  if (e > lo && s < e) out.push({ op: node.entry.op, start: s, end: e, seq: node.entry.seq });
  avlOverlap(store, node.right, lo, hi, resolved, out);
};

// ── Marker structural HAMT (O(1) block() & hasChildren()) ────────────────────

interface Claim {
  readonly opId: MarkOpId;
  readonly seq: number;
  readonly value: unknown;
}

export interface MarkerRunFacts {
  readonly type: string;
  readonly parent: PositionId | "root";
  readonly deleted: boolean;
  readonly livenessId: Stamp | undefined;
}

interface MarkerEntry {
  readonly blockType: readonly Claim[];
  readonly parent: readonly Claim[];
  readonly run: MarkerRunFacts | null;
}

const EMPTY_MARKER_ENTRY: MarkerEntry = Object.freeze({ blockType: [], parent: [], run: null });

const isPointMark = (op: MarkOp): op is MarkOp & { readonly start: { readonly ref: PositionId; readonly bias: "before" }; readonly end: { readonly ref: PositionId; readonly bias: "after" } } =>
  typeof op.start.ref === "object" &&
  typeof op.end.ref === "object" &&
  op.start.bias === "before" &&
  op.end.bias === "after" &&
  pidEquals(op.start.ref, op.end.ref);

const winningClaim = (claims: readonly Claim[]): Claim | undefined => {
  let best: Claim | undefined;
  for (const c of claims) {
    if (best === undefined || stampCompare(c.opId, best.opId) > 0) best = c;
  }
  return best;
};

const effectiveMarker = (e: MarkerEntry): { readonly type: string; readonly parent: PositionId | "root" } | null => {
  if (e.run === null || e.run.deleted) return null;
  const t = winningClaim(e.blockType);
  const p = winningClaim(e.parent);
  return {
    type: typeof t?.value === "string" ? t.value : e.run.type,
    parent: p?.value === "root" ? "root"
      : p?.value !== null && typeof p?.value === "object" && "peer" in (p.value as object)
        ? p.value as PositionId
        : e.run.parent,
  };
};

const parentKeyOf = (e: MarkerEntry | undefined): string | null => {
  const eff = e === undefined ? null : effectiveMarker(e);
  return eff === null || eff.parent === "root" ? null : serializePositionId(eff.parent);
};

// ── Internal persistent state ────────────────────────────────────────────────

interface MarkStoreState {
  readonly rootToken: symbol;
  readonly log: OpLog;
  readonly seen: IdMap<true>;
  readonly retired: IdMap<true>;
  readonly tree: IntervalNode | null;
  readonly pending: readonly TreeEntry[];
  readonly liveEntries: IdMap<TreeEntry | undefined>;
  readonly byMarker: IdMap<MarkerEntry>;
  readonly byMarkerClaim: IdMap<string | undefined>;
  readonly children: IdMap<number | undefined>;
  readonly exoticStructural: number;
}

const stateOf = new WeakMap<MarkStore, MarkStoreState>();

const putMarker = (
  byMarker: IdMap<MarkerEntry>,
  children: IdMap<number | undefined>,
  key: string,
  next: MarkerEntry,
): { readonly byMarker: IdMap<MarkerEntry>; readonly children: IdMap<number | undefined> } => {
  const was = parentKeyOf(byMarker.get(key));
  const is = parentKeyOf(next);
  let nextChildren = children;
  if (was !== is) {
    if (was !== null) {
      const n = (nextChildren.get(was) ?? 1) - 1;
      nextChildren = nextChildren.set(was, n === 0 ? undefined : n);
    }
    if (is !== null) {
      nextChildren = nextChildren.set(is, (nextChildren.get(is) ?? 0) + 1);
    }
  }
  return { byMarker: byMarker.set(key, next), children: nextChildren };
};

const isStructuralType = (type: string): boolean => type === "blockType" || type === "parent";

const wrapState = (st: MarkStoreState): MarkStore => {
  const overlapMarks = (store: RunStore, lo: number, hi: number, resolved: Map<Anchor, number> = new Map()): readonly ResolvedMark[] => {
    if (lo >= hi || (st.tree === null && st.pending.length === 0)) return [];
    const hits: (ResolvedMark & { readonly seq: number })[] = [];
    avlOverlap(store, st.tree, lo, hi, resolved, hits);
    for (const entry of st.pending) {
      let s = resolved.get(entry.op.start);
      if (s === undefined) resolved.set(entry.op.start, (s = resolveAnchorInStore(store, entry.op.start)));
      let e = resolved.get(entry.op.end);
      if (e === undefined) resolved.set(entry.op.end, (e = resolveAnchorInStore(store, entry.op.end)));
      if (s < hi && e > lo && s < e) hits.push({ op: entry.op, start: s, end: e, seq: entry.seq });
    }
    if (hits.length > 1) hits.sort((a, b) => a.seq - b.seq);
    return hits.map(({ op, start, end }) => ({ op, start, end }));
  };

  const block = (store: RunStore, markerId: PositionId): BlockInfo | null => {
    const key = serializePositionId(markerId);
    const e = st.byMarker.get(key);
    if (e === undefined || e.run === null || e.run.deleted) return null;
    const off = store.offsetOf(markerId);
    if (off === null) return null;
    if (st.exoticStructural === 0) {
      const eff = effectiveMarker(e)!;
      return Object.freeze({ markerId, off, type: eff.type, parent: eff.parent });
    }
    // Exotic multi-position `blockType` or `parent` mark present: fold exact attrs at `off`.
    const attrs = foldAttrsAt(overlapMarks(store, off, off + 1), off);
    const t = attrs["blockType"];
    const p = attrs["parent"];
    const type = typeof t === "string" ? t : e.run.type;
    const parent: PositionId | "root" = p === "root" ? "root"
      : p !== null && typeof p === "object" && "peer" in (p as object)
        ? p as PositionId
        : e.run.parent;
    return Object.freeze({ markerId, off, type, parent });
  };

  const hasChildren = (store: RunStore, parentId: PositionId): boolean => {
    const key = serializePositionId(parentId);
    const pe = st.byMarker.get(key);
    if (pe === undefined || pe.run === null || pe.run.deleted) return false;
    if (st.exoticStructural === 0) return (st.children.get(key) ?? 0) > 0;
    // Exotic multi-position `parent` mark present: derive exact answer from live markers in `store`.
    for (const r of store.runs()) {
      if (r.kind !== "marker" || r.deleted) continue;
      const info = block(store, r.id);
      if (info !== null && info.parent !== "root" && pidEquals(info.parent, parentId)) return true;
    }
    return false;
  };

  const add = (store: RunStore, op: MarkOp): MarkStore => {
    const idKey = serializePositionId(op.id);
    if (st.seen.get(idKey) === true) return self;

    const seq = st.log.size;
    const log = logPush(st.log, op);
    const seen = st.seen.set(idKey, true);
    let { retired, tree, pending, liveEntries, byMarker, byMarkerClaim, children, exoticStructural } = st;

    if (op.action === "remove" && op.target !== undefined) {
      const deadKey = serializePositionId(op.target);
      retired = retired.set(deadKey, true);
      const live = liveEntries.get(deadKey);
      if (live !== undefined) {
        liveEntries = liveEntries.set(deadKey, undefined);
        const inPending = pending.findIndex((p) => p.key === deadKey);
        if (inPending >= 0) {
          pending = Object.freeze([...pending.slice(0, inPending), ...pending.slice(inPending + 1)]);
        } else {
          tree = avlRemove(store, tree, live, new Map());
        }
        if (isStructuralType(live.op.type) && !isPointMark(live.op)) exoticStructural--;
      }
      const markerKey = byMarkerClaim.get(deadKey);
      if (markerKey !== undefined) {
        byMarkerClaim = byMarkerClaim.set(deadKey, undefined);
        const cur = byMarker.get(markerKey)!;
        const updated: MarkerEntry = {
          ...cur,
          blockType: cur.blockType.filter((c) => serializePositionId(c.opId) !== deadKey),
          parent: cur.parent.filter((c) => serializePositionId(c.opId) !== deadKey),
        };
        ({ byMarker, children } = putMarker(byMarker, children, markerKey, updated));
      }
      return wrapState({
        rootToken: st.rootToken, log, seen, retired, tree, pending, liveEntries,
        byMarker, byMarkerClaim, children, exoticStructural,
      });
    }

    // Live claim unless named by a retirement that arrived earlier.
    if (retired.get(idKey) !== true) {
      const entry: TreeEntry = Object.freeze({ op, seq, key: idKey });
      liveEntries = liveEntries.set(idKey, entry);
      if (hasForeignAnchor(store, op)) {
        pending = Object.freeze([...pending, entry]);
      } else {
        tree = avlInsert(store, tree, entry, new Map());
      }
      if (isStructuralType(op.type)) {
        if (isPointMark(op)) {
          const markerKey = serializePositionId(op.start.ref);
          const cur = byMarker.get(markerKey) ?? EMPTY_MARKER_ENTRY;
          const claim: Claim = { opId: op.id, seq, value: op.action === "add" ? (op.value ?? true) : undefined };
          const updated: MarkerEntry = op.type === "blockType"
            ? { ...cur, blockType: [...cur.blockType, claim] }
            : { ...cur, parent: [...cur.parent, claim] };
          ({ byMarker, children } = putMarker(byMarker, children, markerKey, updated));
          byMarkerClaim = byMarkerClaim.set(idKey, markerKey);
        } else {
          exoticStructural++;
        }
      }
    }

    return wrapState({
      rootToken: st.rootToken, log, seen, retired, tree, pending, liveEntries,
      byMarker, byMarkerClaim, children, exoticStructural,
    });
  };

  const applySplice = (
    deleteIds: readonly PositionId[],
    reviveIds: readonly PositionId[],
    livenessId: Stamp | undefined,
    inserted: readonly Run[],
  ): MarkStore => {
    if ((deleteIds.length > 0 || reviveIds.length > 0) && livenessId === undefined) {
      throw new Error("MarkStore.applySplice: livenessId is required when deleteIds or reviveIds is non-empty");
    }
    let { byMarker, children } = st;
    let changed = false;

    const flipLiveness = (ids: readonly PositionId[], deleted: boolean): void => {
      for (const id of ids) {
        const key = serializePositionId(id);
        const e = byMarker.get(key);
        if (e === undefined || e.run === null) continue;
        const cur = e.run.livenessId;
        if (cur !== undefined && !(livenessId !== undefined && stampCompare(livenessId, cur) > 0)) continue;
        const next: MarkerEntry = { ...e, run: { ...e.run, deleted, livenessId } };
        ({ byMarker, children } = putMarker(byMarker, children, key, next));
        changed = true;
      }
    };

    if (deleteIds.length > 0) flipLiveness(deleteIds, true);
    if (reviveIds.length > 0) flipLiveness(reviveIds, false);

    for (const r of inserted) {
      if (r.kind !== "marker") continue;
      const key = serializePositionId(r.id);
      const cur = byMarker.get(key) ?? EMPTY_MARKER_ENTRY;
      const next: MarkerEntry = {
        ...cur,
        run: { type: r.markerType, parent: r.parent ?? "root", deleted: r.deleted === true, livenessId: r.livenessId },
      };
      ({ byMarker, children } = putMarker(byMarker, children, key, next));
      changed = true;
    }

    if (!changed) return self;
    return wrapState({ ...st, byMarker, children });
  };

  const self: MarkStore = Object.freeze<MarkStore>({
    get size() { return st.log.size; },
    has: (id) => st.seen.get(serializePositionId(id)) === true,
    add,
    applySplice,
    attrsAt: (store, offset) => foldAttrsAt(overlapMarks(store, offset, offset + 1), offset),
    winnerAt: (store, offset, type) => winningClaimAt(overlapMarks(store, offset, offset + 1), offset, type),
    block,
    hasChildren,
    slice: (store, lo = 0, hi = store.liveLength(), anchorCache) => {
      if (lo >= hi) return EMPTY_SLICE;
      return makeMarkSlice(overlapMarks(store, lo, hi, anchorCache), lo, hi);
    },
    opsSince: (prev) => {
      if (prev === self) return [];
      const prevSt = stateOf.get(prev);
      if (prevSt === undefined || prevSt.rootToken !== st.rootToken) return null;
      if (!logIsPrefix(prevSt.log, st.log)) return null;
      return prevSt.log.size === st.log.size ? [] : logRange(st.log, prevSt.log.size);
    },
    ops: () => walkLog(st.log.root, st.log.depth),
  });

  stateOf.set(self, st);
  return self;
};

const EMPTY_ROOT_TOKEN = Symbol("markStore:empty");

/** Shared empty `MarkStore` (zero markers, zero ops) for empty slots and bare docs. */
export const EMPTY_MARK_STORE: MarkStore = wrapState({
  rootToken: EMPTY_ROOT_TOKEN,
  log: EMPTY_LOG,
  seen: emptyIdMap<true>(),
  retired: emptyIdMap<true>(),
  tree: null,
  pending: Object.freeze([]),
  liveEntries: emptyIdMap<TreeEntry | undefined>(),
  byMarker: emptyIdMap<MarkerEntry>(),
  byMarkerClaim: emptyIdMap<string | undefined>(),
  children: emptyIdMap<number | undefined>(),
  exoticStructural: 0,
});

/** Build a persistent `MarkStore` seeded from `store`'s markers and optional initial `ops`. */
export const markStore: MarkStoreFactory = (store, ops = []) => {
  const markerEntries: [string, MarkerEntry][] = [];
  const childCounts = new Map<string, number>();
  for (const r of store.runs()) {
    if (r.kind !== "marker") continue;
    const key = serializePositionId(r.id);
    const parent = r.parent ?? "root";
    const deleted = r.deleted === true;
    markerEntries.push([key, { blockType: [], parent: [], run: { type: r.markerType, parent, deleted, livenessId: r.livenessId } }]);
    if (!deleted && parent !== "root") {
      const pk = serializePositionId(parent);
      childCounts.set(pk, (childCounts.get(pk) ?? 0) + 1);
    }
  }
  if (markerEntries.length === 0 && ops.length === 0) return EMPTY_MARK_STORE;
  let ms = wrapState({
    rootToken: Symbol("markStore"),
    log: EMPTY_LOG,
    seen: emptyIdMap<true>(),
    retired: emptyIdMap<true>(),
    tree: null,
    pending: Object.freeze([]),
    liveEntries: emptyIdMap<TreeEntry | undefined>(),
    byMarker: idMapFromEntries(markerEntries),
    byMarkerClaim: emptyIdMap<string | undefined>(),
    children: idMapFromEntries<number | undefined>([...childCounts.entries()]),
    exoticStructural: 0,
  });
  for (const op of ops) ms = ms.add(store, op);
  return ms;
};
