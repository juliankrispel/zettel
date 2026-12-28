import { pid, pidEquals, stampEquals, type PositionId, type Stamp } from "./ids.js";
import { runLength, liveLength as runLiveLength, type IslandRun, type Run, type TextRun } from "./runs.js";
import { spliceRuns, spliceRunsWith, livenessKeys, type InsertRef } from "./ops.js";
import type { RunStore, Chunk, ChunkId } from "./store.js";
import { idMapEntries, idMapFromEntries, type IdMap } from "./id-hamt.js";
import type { FallbackSink } from "./fallback.js";

// ─────────────────────────────────────────────────────────────────────────────
// SumTree — a persistent (immutable, structurally-frozen) B+tree of run chunks.
//
// Leaves = chunks: a contiguous slice of the run array, a stable ChunkId and a
// version bumped when the leaf's runs change. Internal nodes carry a Summary fold
// over their children, and every leaf an order key (see "Order keys"). A secondary ID index
// maps every position id and chunk id to its leaf, so isDeleted is O(1)+O(leaf) and offsetOf
// adds an O(log n) descent by the leaf's key. Reads (liveLength/fullLength O(1);
// positionIdAt/blockAt summary-guided O(log n)) are the point of the structure. Nothing is kept
// per leaf outside the tree: an edit copies root-to-leaf paths and index paths, and an old store
// pins only what its edit copied.
//
// applySplice is PATH-COPY for the single-leaf case (descend to the edited leaf,
// copy only the root→leaf path, share every sibling subtree by reference, local seam
// re-canonicalization at the ≤3 affected leaves, BALANCED split on overflow with the
// left half keeping the leaf's id and the right half(ves) getting fresh id(s) — see
// "Path-copy applySplice" below) AND for multi-leaf LIVENESS RANGES
// or REVIVES (flip liveness in each affected leaf independently in place — no
// merge, no rebalance, since a liveness flip never shrinks a leaf's full length —
// splitting only the ONE leaf that also receives inserted content, if any, on
// overflow; see "Multi-leaf LIVENESS RANGE path-copy" below). It falls back to the
// original REBUILD-FIRST path (spliceRuns → re-chunk → rebuild, O(n)) only for the
// narrow shapes neither fast path can yet attribute cleanly (see each function's
// own doc comment) — every path is provably bit-identical to arrayStore (same
// spliceRuns). Doctrine: any rebuild-first shape must name its known clients here
// or at the fallback site; undo/redo revive is a real client, not "unrealistic."
// No classes — factory functions + frozen plain-data nodes.
//
// Naming those clients is necessary and not sufficient — the
// fallback also COUNTS itself through a FallbackSink. See "The rebuild-first fallback, and how it
// announces itself" below for the reason vocabulary and the client table it replaces this
// paragraph's prose with.
// ─────────────────────────────────────────────────────────────────────────────

const FANOUT = 32; // internal-node child count
const LEAF_TARGET = 64; // target full positions (tombstones incl.) per leaf

export interface Summary {
  readonly liveLen: number; // sum of live positions
  readonly fullLen: number; // incl. tombstones
  readonly markerCount: number; // LIVE markers (blockAt short-circuit relies on this)
  readonly islandCount: number; // LIVE islands
}

// A leaf IS a Chunk (id + version + runs) plus a summary — but NOT `liveLength`
// itself: that's derived O(1) from `summary.liveLen` only at the chunks() seam,
// so leaf construction sites don't need to thread it through.
// Reached through leafRuns() so a leaf could later become a lazy handle
// (hydration stubbed).
// `key` is the leaf's ORDER KEY: strings compare in document order within one store, so a
// descent by key finds a leaf's path, and with it its offsets and neighbours (see "Order keys"
// below). `lastKey` is the key of an internal node's rightmost leaf.
interface Leaf extends Omit<Chunk, "liveLength"> {
  readonly kind: "leaf";
  readonly summary: Summary;
  readonly key: string;
}
interface Internal {
  readonly kind: "internal";
  readonly children: readonly Node[];
  readonly summary: Summary;
  readonly lastKey: string;
}
type Node = Leaf | Internal;

// Stub seam for lazy hydration: today a leaf's runs are inline.
const leafRuns = (leaf: Leaf): readonly Run[] => leaf.runs;

const idKey = (p: PositionId): string => `${p.peer}:${p.counter}`;

const atomOrTextIdAt = (r: Run, i: number): PositionId =>
  r.kind === "text" ? pid((r as TextRun).startId.peer, (r as TextRun).startId.counter + i) : r.id;

// Where `id` sits in this run, or -1 when the run does not hold it (peer+counter range for text,
// id equality for atoms). A number, not an object: `offsetOf` asks it of every run before `id`'s.
const runContains = (r: Run, id: PositionId): number => {
  if (r.kind !== "text") return pidEquals(r.id, id) ? 0 : -1;
  const within = id.counter - r.startId.counter;
  return r.startId.peer === id.peer && within >= 0 && within < r.text.length ? within : -1;
};

// ── Summaries ────────────────────────────────────────────────────────────────

const runSummary = (r: Run): Summary => {
  const live = runLiveLength(r);
  return {
    liveLen: live,
    fullLen: runLength(r),
    markerCount: r.kind === "marker" && !r.deleted ? 1 : 0,
    islandCount: r.kind === "island" && !r.deleted ? 1 : 0,
  };
};

const addSummary = (a: Summary, b: Summary): Summary => ({
  liveLen: a.liveLen + b.liveLen,
  fullLen: a.fullLen + b.fullLen,
  markerCount: a.markerCount + b.markerCount,
  islandCount: a.islandCount + b.islandCount,
});

const EMPTY_SUMMARY: Summary = { liveLen: 0, fullLen: 0, markerCount: 0, islandCount: 0 };

const foldRuns = (runs: readonly Run[]): Summary => runs.reduce((s, r) => addSummary(s, runSummary(r)), EMPTY_SUMMARY);
const foldNodes = (nodes: readonly Node[]): Summary => nodes.reduce((s, n) => addSummary(s, n.summary), EMPTY_SUMMARY);

// ── Chunking ─────────────────────────────────────────────────────────────────

// Partition runs into leaf-sized run-slices (≤ LEAF_TARGET full positions each).
// Text runs longer than the target are split at position boundaries — unobservable;
// applySplice re-merges via spliceRuns' recompress.
const chunkRuns = (runs: readonly Run[], target: number): Run[][] => {
  const norm: Run[] = [];
  for (const r of runs) {
    if (r.kind === "text" && r.text.length > target) {
      for (let off = 0; off < r.text.length; off += target) {
        norm.push({ ...r, startId: pid(r.startId.peer, r.startId.counter + off), text: r.text.slice(off, off + target) });
      }
    } else norm.push(r);
  }
  const leaves: Run[][] = [];
  let cur: Run[] = [];
  let curLen = 0;
  for (const r of norm) {
    const rl = runLength(r);
    if (cur.length > 0 && curLen + rl > target) {
      leaves.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(r);
    curLen += rl;
  }
  if (cur.length > 0) leaves.push(cur);
  if (leaves.length === 0) leaves.push([]); // always at least one (possibly empty) leaf
  return leaves;
};

// ── Leaf identity (rebuild-first positional reuse) ──────────────

// Includes the clock: a stamp that differs only by clock is a different LWW identity.
const livenessEq = stampEquals;

const runEqual = (a: Run, b: Run): boolean => {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if ((a.deleted ?? false) !== (b.deleted ?? false)) return false;
  // A livenessId-only change (e.g. re-deleting an already-dead span with a higher-ranked
  // op id) must still count as a changed run, or a later revive would be resolved against
  // a stale LWW identity and the sumTree would diverge from arrayStore.
  if (!livenessEq(a.livenessId, b.livenessId)) return false;
  if (a.kind === "text" && b.kind === "text") return pidEquals(a.startId, b.startId) && a.text === b.text && a.attrs === b.attrs;
  if (a.kind === "marker" && b.kind === "marker")
    return pidEquals(a.id, b.id) && a.markerType === b.markerType && a.attrs === b.attrs &&
      (a.parent === undefined) === (b.parent === undefined) && (a.parent === undefined || pidEquals(a.parent, b.parent!));
  return false; // islands / inline-objects: conservative (fall back to reference above)
};

const runsEqual = (a: readonly Run[], b: readonly Run[]): boolean =>
  a.length === b.length && a.every((r, i) => runEqual(r, b[i]!));

// ── Tree construction ────────────────────────────────────────────────────────

// A store version is its root, its id index and its chunk-id counter: nothing per leaf. Every
// position read finds its leaf in the index and its place by descending the tree (`locate`), so
// an edit copies only root-to-leaf paths and an old version pins only the paths it copied.
interface Built {
  readonly root: Node;
  readonly idIndex: IdIndex;
  readonly nextCounter: number;
}

const lastKeyOf = (n: Node): string => (n.kind === "leaf" ? n.key : n.lastKey);

const makeLeaf = (id: ChunkId, version: number, runs: readonly Run[], key: string): Leaf =>
  Object.freeze({ kind: "leaf", id, version, runs: Object.freeze(runs.slice()), summary: foldRuns(runs), key });

const makeInternal = (children: readonly Node[]): Internal =>
  Object.freeze({ kind: "internal", children: Object.freeze(children), summary: foldNodes(children), lastKey: lastKeyOf(children[children.length - 1]!) });

// `nodes` in ceil(n / FANOUT) balanced groups.
const pack = (nodes: readonly Node[]): Node[] => {
  const size = Math.ceil(nodes.length / Math.ceil(nodes.length / FANOUT));
  const out: Node[] = [];
  for (let i = 0; i < nodes.length; i += size) out.push(makeInternal(nodes.slice(i, i + size)));
  return out;
};

// The root over a pass's replacement nodes, or over a build's leaves: packed until one node is left.
const rootOver = (nodes: readonly Node[]): Node => {
  let level = nodes;
  while (level.length > 1) level = pack(level);
  return level[0]!;
};

// ── Order keys ───────────────────────────────────────────────────────────────
//
// A leaf's key is a string over DIGITS, which are in ASCII order, so `<` on keys is document
// order. Within one store keys strictly increase left to right, and an internal node's `lastKey`
// is its last child's; keys are never compared across stores. A leaf replaced in place keeps its
// key; when a leaf splits, its first piece keeps the key and the further pieces take keys between
// it and the old successor's (`buildLeafReplacement`). A key is read as a base-62 fraction, so "V"
// and "V0" have the same value. No two keys share a value, which keeps `<` on keys and value order
// the same: where neither key is a prefix of the other the first differing digit decides both, and
// a proper prefix is the smaller in both unless the longer key's extra digits are all "0".
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
const digitAt = (s: string, i: number): number => {
  if (i >= s.length) return 0;
  const c = s.charCodeAt(i);
  return c <= 57 ? c - 48 : c <= 90 ? c - 55 : c - 61;
};
const B = BigInt(BASE);
const valueAt = (s: string, len: number): bigint => { let v = 0n; for (let i = 0; i < len; i++) v = v * B + BigInt(digitAt(s, i)); return v; };
const keyOf = (v: bigint, len: number): string => { let s = ""; for (let i = 0; i < len; i++, v /= B) s = DIGITS[Number(v % B)]! + s; return s; };
const ROOM = 31n;

// `m` keys strictly between `lo` and `hi` (undefined: above every key), all of one length, the
// shortest that fits. Every gap between them is one unit of that length except the gap after key
// `room` (0 is `lo`), which takes the rest and keeps at least ROOM units: the next split is expected
// there, and stays at this length until those units run out, one per new key. Half a digit of room
// means a split in a one-unit gap needs one more digit, never two (62 ≥ m + 31 for m up to 31).
const spacedKeys = (lo: string, hi: string | undefined, m: number, room: number): string[] => {
  let len = Math.max(lo.length, hi?.length ?? 0);
  const span = (): bigint => (hi === undefined ? B ** BigInt(len) : valueAt(hi, len)) - valueAt(lo, len);
  while (span() < BigInt(m) + ROOM) len++;
  const big = span() - BigInt(m);
  const keys: string[] = [];
  for (let i = 0, v = valueAt(lo, len); i < m; i++) keys.push(keyOf((v += i === room ? big : 1n), len));
  return keys;
};

// ── Descent by key ───────────────────────────────────────────────────────────

interface Located {
  readonly leaf: Leaf;
  readonly path: readonly { readonly node: Internal; readonly index: number }[]; // root first
  readonly liveStart: number;
  readonly fullStart: number;
}

// The path to the leaf whose key is `key`, with the live and full offsets of its start: at each
// level, the first child whose last key is not below `key`. O(depth x FANOUT).
const locate = (root: Node, key: string): Located => {
  const path: { node: Internal; index: number }[] = [];
  let node = root;
  let liveStart = 0;
  let fullStart = 0;
  for (;;) {
    treeNodeVisits++;
    if (node.kind === "leaf") break;
    let i = 0;
    for (; i < node.children.length - 1; i++) {
      const c = node.children[i]!;
      if (lastKeyOf(c) >= key) break;
      liveStart += c.summary.liveLen;
      fullStart += c.summary.fullLen;
    }
    path.push({ node, index: i });
    node = node.children[i]!;
  }
  if (node.key !== key) throw new Error(`sumtree: no leaf has order key ${key}`);
  return { leaf: node, path, liveStart, fullStart };
};

const edgeLeaf = (from: Node, last: boolean): Leaf => {
  let node = from;
  for (;;) {
    treeNodeVisits++;
    if (node.kind === "leaf") return node;
    node = node.children[last ? node.children.length - 1 : 0]!;
  }
};

// The leaf just before (-1) or after (+1) a located leaf, through its path. O(depth).
const neighbour = (at: Located, step: -1 | 1): Leaf | undefined => {
  for (let k = at.path.length - 1; k >= 0; k--) {
    const { node, index } = at.path[k]!;
    const sibling = node.children[index + step];
    if (sibling !== undefined) return edgeLeaf(sibling, step < 0);
  }
  return undefined;
};

// Every leaf in document order, from the leaf whose key is `key` (from the first leaf when
// undefined), lazily: a reader that stops early pays only for the leaves it took.
function* leavesFrom(root: Node, key?: string): Generator<Leaf> {
  const stack: { node: Internal; index: number }[] = [];
  let node: Node = root;
  if (key !== undefined) {
    const at = locate(root, key);
    for (const { node: n, index } of at.path) stack.push({ node: n, index });
    node = at.leaf;
  }
  for (;;) {
    while (node.kind === "internal") {
      treeNodeVisits++;
      stack.push({ node, index: 0 });
      node = node.children[0]!;
    }
    treeNodeVisits++;
    yield node;
    let top: { node: Internal; index: number } | undefined;
    for (;;) {
      top = stack[stack.length - 1];
      if (top === undefined) return;
      if (++top.index < top.node.children.length) break;
      stack.pop();
    }
    node = top.node.children[top.index]!;
  }
}

// Test-only instrumentation: counts the spans `indexLeaves` writes (below), so tests can assert
// an edit writes the spans of the CHANGED leaves only, never every leaf's (that the incremental
// path ran, not a disguised full rebuild). Not part of any public contract.
let idIndexSetCount = 0;
export const debugIdIndexSetCount = (): number => idIndexSetCount;
export const debugResetIdIndexSetCount = (): void => {
  idIndexSetCount = 0;
};

let buildTreeCount = 0;
export const debugBuildTreeCount = (): number => buildTreeCount;
export const debugResetBuildTreeCount = (): void => {
  buildTreeCount = 0;
};

// Test-only instrumentation: counts LEAVES ENTERED by `runsFrom`'s generator body (below), so a
// test can assert arrival is bounded — the entire reason this primitive exists (see the header's
// "Reads" paragraph and store.ts's runsFrom doc comment: "a caller reading ONE block pays block
// length, not document length"). A content-only equality check (the differential harness's
// runsFrom self-consistency check) cannot catch a regression that scans every leaf from 0 before
// arriving at `id`'s leaf: the loop's own `started` skip-guard makes that shape OUTPUT-identical
// to arriving directly at the target leaf, since every run before it fails the containment check
// and gets skipped — only the SCAN COST differs. This counter is what makes that cost
// observable/countable, per the "counted, never timed" doctrine.
let runsFromLeafVisits = 0;
export const debugRunsFromLeafVisits = (): number => runsFromLeafVisits;
export const debugResetRunsFromLeafVisits = (): void => {
  runsFromLeafVisits = 0;
};

// Test-only instrumentation for the output-sensitive island walk. A content assertion cannot
// distinguish summary-guided descent from flatten-and-filter: both return the same islands. The
// leaf count makes the cost claim observable, including its sharpest case -- zero leaves entered
// for an island-free tree.
let liveIslandLeafVisits = 0;
export const debugLiveIslandLeafVisits = (): number => liveIslandLeafVisits;
export const debugResetLiveIslandLeafVisits = (): void => {
  liveIslandLeafVisits = 0;
};

// Test-only instrumentation: every tree node (internal or leaf) entered by a walk or a descent.
// An edit's cost claim -- the root-to-leaf paths it touches, never the whole tree -- is
// countable as this number staying bounded by the tree's depth as the document grows
// (apply-scaling.test.ts).
let treeNodeVisits = 0;
export const debugTreeNodeVisits = (): number => treeNodeVisits;
export const debugResetTreeNodeVisits = (): void => {
  treeNodeVisits = 0;
};

// ── The id index ─────────────────────────────────────────────────────────────
//
// Two persistent HAMTs, path-copied per edit. `chunks` maps each chunk id to its leaf. `spans`
// maps position ids by SPAN, not one by one: a span is counters [lo, hi) of one peer that sit
// together in one leaf, cut at multiples of BUCKET, and it is filed under `peer:bucket`, in a
// list sorted by `lo`. A paste allocates its ids consecutively, so a leaf it fills is one or two
// spans, where an entry per atom made about 64.
//
// An edit writes the spans of the leaves it changed. A leaf it replaced holds no atom any more:
// each moved, whole, into a changed leaf, whose spans cover it. So a span already filed either
// lies inside a new one or misses every new one, and the update drops the old spans a new one
// meets. (Were one only partly covered, the rest of its atoms would lose their entry, which
// `debugCheckTree` reports.)
const BUCKET = 64;
interface Span { readonly lo: number; readonly hi: number; readonly leaf: Leaf }
interface IdIndex { readonly chunks: IdMap<Leaf>; readonly spans: IdMap<readonly Span[]> }

const bucketKey = (peer: string, counter: number): string => `${peer}:${Math.floor(counter / BUCKET)}`;

const leafOf = ({ spans }: IdIndex, id: PositionId): Leaf | undefined =>
  spans.get(bucketKey(id.peer, id.counter))?.find((s) => s.lo <= id.counter && id.counter < s.hi)?.leaf;

// The new spans of `leaves`, by bucket key.
const spansByBucket = (leaves: readonly Leaf[]): Map<string, Span[]> => {
  const out = new Map<string, Span[]>();
  const file = (peer: string, lo: number, hi: number, leaf: Leaf): void => {
    for (let b = lo - (lo % BUCKET); b < hi; b += BUCKET) {
      idIndexSetCount++;
      const key = bucketKey(peer, b);
      const list = out.get(key) ?? out.set(key, []).get(key)!;
      list.push({ lo: Math.max(lo, b), hi: Math.min(hi, b + BUCKET), leaf });
    }
  };
  for (const leaf of leaves) {
    let peer = "", lo = 0, hi = 0;
    for (const r of leafRuns(leaf)) {
      const { peer: p, counter } = atomOrTextIdAt(r, 0);
      if (p === peer && counter === hi) { hi += runLength(r); continue; }
      if (hi > lo) file(peer, lo, hi, leaf);
      peer = p; lo = counter; hi = counter + runLength(r);
    }
    if (hi > lo) file(peer, lo, hi, leaf);
  }
  return out;
};

const byLo = (a: Span, b: Span): number => a.lo - b.lo;

// The index after `leaves` changed; from scratch when there is no previous index (buildTree, and
// the rebuild-first fallback, which repacks every leaf).
const indexLeaves = (prev: IdIndex | undefined, leaves: readonly Leaf[]): IdIndex => {
  const chunks = leaves.map((leaf) => [leaf.id, leaf] as const);
  const spans = [...spansByBucket(leaves)].map(([key, added]) => {
    const kept = prev?.spans.get(key)?.filter((s) => !added.some((a) => a.lo < s.hi && s.lo < a.hi)) ?? [];
    return [key, Object.freeze([...kept, ...added].sort(byLo))] as const;
  });
  if (prev === undefined) return { chunks: idMapFromEntries(chunks), spans: idMapFromEntries(spans) };
  return { chunks: prev.chunks.setAll(chunks), spans: prev.spans.setAll(spans) };
};

const buildTree = (runs: readonly Run[], prevLeaves: readonly Leaf[] | undefined, startCounter: number): Built => {
  buildTreeCount++;
  const slices = chunkRuns(runs, LEAF_TARGET);
  let counter = startCounter;
  const keys = spacedKeys("", undefined, slices.length, slices.length); // packed low: the room is above, for appends
  const leaves: Leaf[] = slices.map((slice, i) => {
    const prev = prevLeaves?.[i];
    if (prev) return makeLeaf(prev.id, runsEqual(slice, prev.runs) ? prev.version : prev.version + 1, slice, keys[i]!);
    return makeLeaf(`c${counter++}`, 0, slice, keys[i]!);
  });

  // chunkRuns guarantees ≥1 leaf.
  return { root: rootOver(leaves), idIndex: indexLeaves(undefined, leaves), nextCounter: counter };
};

// ── Reads ────────────────────────────────────────────────────────────────────

// LIVE-space descent: id at a live offset. O(log n) via child liveLen summaries.
const positionIdAt = (root: Node, offset: number): PositionId => {
  if (offset < 0 || offset >= root.summary.liveLen) throw new RangeError(`offset ${offset} out of range (live count ${root.summary.liveLen})`);
  let node = root;
  let rem = offset;
  while (node.kind === "internal") {
    let moved = false;
    for (const child of node.children) {
      if (rem < child.summary.liveLen) {
        node = child;
        moved = true;
        break;
      }
      rem -= child.summary.liveLen;
    }
    if (!moved) throw new RangeError(`offset ${offset} out of range`); // unreachable given the guard
  }
  for (const r of leafRuns(node)) {
    if (r.deleted) continue;
    const len = runLength(r);
    if (rem < len) return atomOrTextIdAt(r, rem);
    rem -= len;
  }
  throw new RangeError(`offset ${offset} out of range`); // unreachable
};

// Rightmost LIVE marker id in a subtree (O(log n) via markerCount summaries).
const lastMarkerIn = (node: Node): PositionId | null => {
  if (node.summary.markerCount === 0) return null;
  if (node.kind === "leaf") {
    const runs = leafRuns(node);
    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i]!;
      if (!r.deleted && r.kind === "marker") return r.id;
    }
    return null;
  }
  for (let i = node.children.length - 1; i >= 0; i--) {
    const m = lastMarkerIn(node.children[i]!);
    if (m) return m;
  }
  return null;
};

// LIVE-space nearest preceding marker (strictly before `offset`), skipping dead runs.
// Summary-guided: whole subtrees left of `offset` contribute only their rightmost live
// marker; only the straddling child is descended. O(log n).
const blockAt = (root: Node, offset: number): PositionId | null => {
  if (offset <= 0 || root.summary.markerCount === 0) return null;
  let acc = 0;
  let last: PositionId | null = null;
  const walk = (node: Node): boolean => {
    // returns true once acc has reached offset (stop)
    if (acc >= offset) return true;
    if (node.kind === "leaf") {
      for (const r of leafRuns(node)) {
        if (r.deleted) continue;
        if (acc >= offset) return true;
        if (r.kind === "marker") last = r.id;
        acc += runLength(r);
      }
      return acc >= offset;
    }
    for (const child of node.children) {
      if (acc >= offset) return true;
      if (acc + child.summary.liveLen <= offset) {
        // whole child is strictly before offset — its rightmost live marker precedes it
        const m = lastMarkerIn(child);
        if (m) last = m;
        acc += child.summary.liveLen;
      } else if (walk(child)) return true;
    }
    return acc >= offset;
  };
  walk(root);
  return last;
};

// Every LIVE top-level island in document order. Output-sensitive via islandCount: a zero root
// returns without entering a leaf; otherwise only positive branches are descended. A positive
// leaf may contain neighbouring non-island runs, bounded by LEAF_TARGET, so work is proportional
// to the island-bearing tree frontier rather than the surrounding document.
const liveIslands = function* (node: Node): Generator<IslandRun> {
  if (node.summary.islandCount === 0) return;
  if (node.kind === "leaf") {
    liveIslandLeafVisits++;
    for (const r of leafRuns(node)) {
      if (r.kind === "island" && r.deleted !== true) yield r;
    }
    return;
  }
  for (const child of node.children) {
    if (child.summary.islandCount > 0) yield* liveIslands(child);
  }
};

// LIVE offset for a live id; collapse-point (live count before it) for a dead id.
// Id-index lookup + the leaf's live start (`liveStartOf`, a descent by its key) + O(leaf)
// in-leaf scan. null for unknown ids.
const offsetOf = (idIndex: IdIndex, liveStartOf: (leaf: Leaf) => number, id: PositionId): number | null => {
  const leaf = leafOf(idIndex, id);
  if (!leaf) return null;
  const base = liveStartOf(leaf);
  let acc = 0;
  for (const r of leafRuns(leaf)) {
    const within = runContains(r, id);
    if (within >= 0) return r.deleted ? base + acc : base + acc + within; // dead: the collapse point
    acc += runLiveLength(r);
  }
  return null; // unreachable: idIndex guarantees the id lives in this leaf
};

// FULL-space (tombstones included) document-order index of `id`. O(log n) via idIndex + locate.
const fullOffsetOf = (idIndex: IdIndex, fullStartOf: (leaf: Leaf) => number, id: PositionId): number | null => {
  const leaf = leafOf(idIndex, id);
  if (!leaf) return null;
  const base = fullStartOf(leaf);
  let acc = 0;
  for (const r of leafRuns(leaf)) {
    const within = runContains(r, id);
    if (within >= 0) return base + acc + within;
    acc += runLength(r);
  }
  return null; // unreachable: idIndex guarantees the id lives in this leaf
};

const isDeleted = (idIndex: IdIndex, id: PositionId): boolean => {
  const leaf = leafOf(idIndex, id);
  if (!leaf) return false;
  for (const r of leafRuns(leaf)) if (runContains(r, id) >= 0) return r.deleted === true;
  return false;
};

// ── Path-copy applySplice (single-leaf fast path) ───────────────────────────
//
// Rebuild-first (used below as the fallback for every other shape) flattens the
// WHOLE tree and lets spliceRuns recompress it end-to-end, so leaf boundaries never
// affect observable behavior. Path-copy touches only the edited leaf, so — per the
// design spec's Finding 1 — it must LOCALLY re-canonicalize the seams with its
// immediate neighbor leaves, or two adjacent same-attrs runs left on either side of
// a leaf boundary would fail to merge and the store would diverge from arrayStore
// (which stays globally recompressed). Mechanism: splice a WINDOW = [prev leaf's
// last run, target leaf's runs, next leaf's first run] through spliceRuns (the same
// canonical recompressor arrayStore relies on) and redistribute the result back
// into ≤3 leaves by ATOM COUNT — prev/next leaves' atom counts are unchanged by the
// edit (deletes tombstone, never remove; the edit never touches their content), only
// their RUN GROUPING at the seam might be, so splitting the window's output at
// exactly those unchanged counts always lands on a valid atom boundary.

// Split a run list at exactly `n` atoms from the front, splitting a text run if `n`
// falls mid-run (non-text runs are always 1 atom, so `n` never lands inside one).
const splitAtomsAt = (runs: readonly Run[], n: number): [Run[], Run[]] => {
  const left: Run[] = [];
  let remaining = n;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const len = runLength(r);
    if (remaining >= len) {
      left.push(r);
      remaining -= len;
      continue;
    }
    if (remaining === 0) return [left, runs.slice(i)];
    if (r.kind === "text") {
      left.push({ ...r, text: r.text.slice(0, remaining) });
      const rightHead: Run = { ...r, startId: pid(r.startId.peer, r.startId.counter + remaining), text: r.text.slice(remaining) };
      return [left, [rightHead, ...runs.slice(i + 1)]];
    }
    throw new Error("splitAtomsAt: cannot split a non-text run mid-atom"); // unreachable: non-text runs are 1 atom
  }
  return [left, []];
};

const atomCount = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLength(r), 0);

// ── Leaf split ───────────────────────────────────────────────────────────────
//
// Split an oversized run list into BALANCED pieces (~target atoms each, none
// exceeding `target`) — NOT lopsided ("target keeps everything, overflow spills
// into a new leaf"). A balanced split never leaves an undersized leaf behind, which
// is why no merge/rebalance is ever needed elsewhere (deletes tombstone in place —
// so a delete never shrinks a leaf either). The common case (a single
// keystroke overflowing an already-near-full leaf) yields exactly 2 pieces of ~half
// each; only a splice whose inserted content alone spans multiple leaf widths (a
// large paste) yields more than 2. Never splits a non-text run mid-atom (see
// splitAtomsAt) and never reissues an id — pieces are exact sub-slices of `runs`.
const splitBalanced = (runs: readonly Run[], target: number): Run[][] => {
  const total = atomCount(runs);
  const numPieces = Math.ceil(total / target); // >= 2, since callers only invoke this when total > target
  const pieceSize = Math.ceil(total / numPieces);
  // One pass, cutting as splitAtomsAt cuts, without re-slicing the rest for each piece: a paste over
  // many leaves copied the runs after each cut once per piece.
  const pieces: Run[][] = [];
  let piece: Run[] = [];
  let room = pieceSize;
  for (let r of runs) {
    while (runLength(r) > room && pieces.length < numPieces - 1) {
      if (room > 0) {
        if (r.kind !== "text") throw new Error("splitBalanced: cannot split a non-text run mid-atom"); // unreachable: non-text runs are 1 atom
        piece.push({ ...r, text: r.text.slice(0, room) });
        r = { ...r, startId: pid(r.startId.peer, r.startId.counter + room), text: r.text.slice(room) };
      }
      pieces.push(piece);
      piece = [];
      room = pieceSize;
    }
    piece.push(r);
    room -= runLength(r);
  }
  pieces.push(piece);
  while (pieces.length < numPieces) pieces.push([]);
  return pieces;
};

// ── The rebuild-first fallback, and how it announces itself ─────────────────
//
// A layer with a
// recompute-from-scratch path must not only NAME the known clients of that path, it must COUNT its
// invocations through a sink a test can observe. This is the counter that makes the naming
// below falsifiable.
//
// ONE fallback site (`applySplice`'s rebuild-first path), so ONE report per applySplice — never
// two. Unlike `projector.ts`, whose three passes hold three INDEPENDENT fast paths and therefore
// pay up to three separate costs per project(), the two fast paths here are ALTERNATIVES guarding
// a single O(document) body: `tryFastSplice ?? tryFastRangeDelete`. Reporting twice would claim two
// costs where one was paid.
//
// But one report must still carry BOTH declines, because the fallback is only reached when both
// fast paths decline and the pair is what identifies the shape. So `reason` is the composite
// `<single-leaf decline>+<range decline>`, POSITIONAL — the left tag is always `tryFastSplice`'s
// and the right always `tryFastRangeDelete`'s, which is what disambiguates the two tags that
// appear in both vocabularies (`unknown-id`, `unresolvable-after`).
//
// Every tag below is assigned AT ITS BRANCH, never re-derived at the fallback site. Both functions
// used to return a bare `null`, which threw away the one fact the fallback needed; re-running the
// shape checks in `applySplice` to recover it would be two claims about one event, and the branch
// and the re-derivation would be free to drift. (This is the same discipline `projector.ts`'s
// `structureDirtyReason` follows, and for the same reason.)
//
// | reason (single+range)                     | known clients |
// | ----------------------------------------- | ------------- |
// | `unresolvable-after+no-liveness-range`     | a pure insert whose `after` id is not in this store. Only a direct store call reaches it: `apply` reports `anchor-absent` and drops the insert before the store sees it (`placeSplice`, ops.ts). On this input `spliceRuns` drops the inserted content, as `arrayStore` does. Pinned by the two controls in sumtree-fallback.test.ts, which assert the resulting document against the arrayStore oracle, not only the reason |
// | `unresolvable-after+unresolvable-after`    | the same, carrying a liveness range as well (delete-and-insert in one op). Half-applies: the delete lands, the insert is dropped |
// | `unknown-id+unknown-id`                    | a delete/revive naming a position this store has never seen — corrupted or cross-document input |
// | `multi-leaf-span+scattered-revive`         | a revive whose ids resolve to a NON-CONTIGUOUS leaf set. Undo of a contiguous delete does NOT reach here (that is the bounded window `tryFastRangeDelete` fast-paths); a selective/partial undo, or a revive assembled from several old deletes, does |
// | `multi-leaf-span+doc-start-outside-range`  | the same shape with `after = "doc-start"`: an insert at absolute position 0 combined with a delete range that does not start in leaf 0 |
// | `degenerate-empty-leaf+no-liveness-range`  | the FIRST insert into an EMPTY document. `chunkRuns` emits one zero-run leaf for an empty run list (its last line), and that is the only way a zero-run leaf can exist — `spliceRuns` tombstones in place and never removes an atom, so no edit can empty a populated leaf. Cheap here by construction (the "whole document" being rebuilt is nothing), but real: a brand-new document's first keystroke takes it |
// | `empty-edit+no-liveness-range`             | a splice with no ids and no content — a genuine no-op, which currently pays a full rebuild to produce an identical tree. No op generator in this repo emits one (`spliceAt` always carries ids or content); recorded because it is reachable through the public `RunStore.applySplice`, not because anything calls it |
//
// One tag below has NO client and is kept as a defensive guard, declared rather than assumed
// away: `degenerate-range-leaf`. It requires a zero-run leaf that OWNS a position id, and
// by the `chunkRuns` argument above a zero-run leaf only ever exists alone, in an empty document,
// holding no ids. The dead-code rule does not reach it: that rule retires a FALLBACK no input
// can reach, and this layer's fallback is reached by seven distinct shapes above. These are
// branches INSIDE a fast
// path whose job is to hand a shape it cannot attribute to a slower path that can — the safety
// margin, not the fallback.
//
// Injected module-level (not per store), so a gate can observe every store in the process with one
// call — the same shape as `debugSetFallbackSinkForTest` in `packages/projection/src/projector.ts`
// and as `debugBuildTreeCount` right here in this file.
// It does NOT replace `debugBuildTreeCount`: that counts `buildTree` CALLS, which include
// legitimate cold construction (`sumTree()` itself), so it cannot tell an unwanted fallback from a
// document being born; this counts the DISPATCH DECISION and names the shape that caused it.
let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};

// A fast path that declined, and WHY. Both `tryFastSplice` and `tryFastRangeDelete` used to answer
// a bare `null`; the tag is the fact `applySplice` needs and `null` discarded.
interface Declined {
  readonly declined: string;
}
type FastEdit = { readonly built: Built; readonly changed: readonly ChunkId[] };
const decline = (tag: string): Declined => ({ declined: tag });
const isDeclined = <T extends object>(r: T | Declined): r is Declined => "declined" in r;

// Which single leaf does this edit touch? `after` only matters when inserting
// (content non-empty) — a pure delete's `after` is always "doc-start" (ops.ts
// omits `insert` entirely when there's no content to place), so it must NOT be used
// to locate a delete-only edit's leaf, or a delete elsewhere in the doc would be
// silently mis-targeted at leaf 0. Declines (→ tryFastRangeDelete, or rebuild-first
// if that also declines) if the edit spans more than one leaf, references an unknown
// id, or touches nothing at all — each with its own tag, so the fallback can say
// which of the three it was without re-deriving it.
const resolveTargetLeaf = (
  { root, idIndex }: Built,
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  after: InsertRef,
  hasContent: boolean,
): Leaf | Declined => {
  let target: Leaf | undefined;
  if (hasContent) {
    target = after === "doc-start" ? edgeLeaf(root, false) : leafOf(idIndex, after);
    if (!target) return decline("unresolvable-after");
  }
  for (const id of [...deleteIds, ...reviveIds]) {
    const leaf = leafOf(idIndex, id);
    if (!leaf) return decline("unknown-id");
    if (target === undefined) target = leaf;
    else if (leaf !== target) return decline("multi-leaf-span");
  }
  return target ?? decline("empty-edit"); // no ids and no content: nothing to locate
};

// Rebuild only the nodes on the path(s) to the leaves in `replacements` (keyed by
// ChunkId → the ONE OR MORE leaves that replace it — more than one exactly when that
// leaf split), sharing every other subtree BY REFERENCE. `bounds` are FULL pre-edit
// offset ranges; descent prunes children outside every range without visiting their
// subtrees. More than one range keeps distant replacement and liveness leaves local
// instead of turning the untouched space between them into work.
//
// Returns an ARRAY of replacement nodes for `node` (normally length 1) so a leaf
// split can propagate: an internal node whose children grew past FANOUT (from
// absorbing new sibling leaves — one extra for an ordinary 2-way leaf split, or
// several at once for a single splice whose content alone spans multiple leaf
// widths, e.g. a large paste — splitBalanced) splits itself the SAME way: packed
// into `ceil(newChildren.length / FANOUT)` BALANCED groups (mirrors buildTree's
// own bottom-up packing, not a fixed 2-way cut — a 2-way cut of e.g. 72 children
// would itself still exceed FANOUT=32 per half and violate the fanout invariant
// one level up) — and returns all of them, so its own parent absorbs the extra
// children in turn. This is genuine multi-level propagation (not a fallback):
// ordinary keystroke-scale edits need ~32 accumulated leaf-splits to even reach a
// parent overflow, but when it does (or a single huge paste jumps straight past
// it), this recursion handles it structurally with no special-casing — a
// grandparent that also overflows just recurses the same way one level up, and a
// root split is handled by the caller packing the returned array until one root is left (`rootOver`).
const rebuildAndSplit = (
  node: Node,
  nodeStart: number,
  bounds: readonly (readonly [number, number])[],
  replacements: ReadonlyMap<ChunkId, readonly Leaf[]>,
): readonly Node[] => {
  treeNodeVisits++;
  const nodeEnd = nodeStart + node.summary.fullLen;
  if (!bounds.some(([lo, hi]) => nodeEnd > lo && nodeStart < hi)) return [node]; // no overlap — share
  if (node.kind === "leaf") return replacements.get(node.id) ?? [node];
  let acc = nodeStart;
  let changed = false;
  const newChildren: Node[] = [];
  for (const c of node.children) {
    const nc = rebuildAndSplit(c, acc, bounds, replacements);
    acc += c.summary.fullLen;
    if (nc.length !== 1 || nc[0] !== c) changed = true;
    newChildren.push(...nc);
  }
  if (!changed) return [node]; // share — nothing under this node moved
  // One node, or on overflow ceil(len/FANOUT) BALANCED groups (`pack`), not a fixed 2-way cut: a
  // 2-way cut alone can still exceed FANOUT per half when a single splice's split fan-out
  // (splitBalanced, e.g. a large paste) adds many more than one extra child at once.
  return pack(newChildren);
};

// Path-copy the single-leaf case: locate the target leaf (id index, O(1)), apply
// the run edit + local seam re-canonicalization, SPLIT the target leaf if the edit
// overflowed it, path-copy the affected leaves (+ the new right leaf(s) on
// split), and rebuild only their ancestor nodes (splitting those too on FANOUT
// overflow — see rebuildAndSplit). Returns null (→ rebuild-first fallback) only for
// what isn't a clean single-leaf edit at all: multi-leaf spans, unknown ids, and
// degenerate (empty) neighbor leaves. Every decline carries its own TAG rather than a
// bare null -- see "The rebuild-first fallback, and how it announces itself" above.
const tryFastSplice = (
  built: Built,
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  livenessId: Stamp | undefined,
  after: InsertRef,
  content: readonly Run[],
): FastEdit | Declined => {
  const { root, idIndex, nextCounter } = built;
  const hasContent = content.length > 0;
  const target = resolveTargetLeaf(built, deleteIds, reviveIds, after, hasContent);
  if (isDeclined(target)) return target;

  const at = locate(root, target.key);
  const prevLeaf = neighbour(at, -1);
  const nextLeaf = neighbour(at, 1);
  if (target.runs.length === 0 || (prevLeaf && prevLeaf.runs.length === 0) || (nextLeaf && nextLeaf.runs.length === 0)) {
    return decline("degenerate-empty-leaf"); // let rebuild-first sort it out
  }

  // Seam re-canonicalization FIRST (merges cross-seam runs), THEN decide the split
  // boundary on the (possibly-merged) result — never the other way round, or a run
  // could straddle the split point and get double-counted/misplaced.
  const prevLastRun = prevLeaf ? prevLeaf.runs[prevLeaf.runs.length - 1]! : undefined;
  const nextFirstRun = nextLeaf ? nextLeaf.runs[0]! : undefined;
  const window: Run[] = [...(prevLastRun ? [prevLastRun] : []), ...target.runs, ...(nextFirstRun ? [nextFirstRun] : [])];
  const windowOut = spliceRuns(window, deleteIds, reviveIds, livenessId, after, content);

  const prevAtoms = prevLastRun ? runLength(prevLastRun) : 0;
  const nextAtoms = nextFirstRun ? runLength(nextFirstRun) : 0;
  const [newPrevTail, rest] = splitAtomsAt(windowOut, prevAtoms);
  const [newTargetRuns, newNextHead] = splitAtomsAt(rest, atomCount(rest) - nextAtoms);

  let counter = nextCounter;
  const replacements = new Map<ChunkId, readonly Leaf[]>();

  // Overflow: BALANCED split, not lopsided (buildLeafReplacement). The left/lower piece keeps
  // the target's ChunkId (version+1) and key — this is why untouched downstream leaves keep
  // their identity, only the split leaf + the new leaf(ves) change. Every further piece gets a
  // FRESH ChunkId from the store's monotonic counter, never reissued.
  if (atomCount(newTargetRuns) > LEAF_TARGET || !runsEqual(newTargetRuns, target.runs)) {
    const replaced = buildLeafReplacement(target, newTargetRuns, counter, () => nextLeaf?.key, { after, content });
    counter = replaced.counter;
    replacements.set(target.id, replaced.leaves);
  }
  if (prevLeaf) {
    const candidate = [...prevLeaf.runs.slice(0, -1), ...newPrevTail];
    if (!runsEqual(candidate, prevLeaf.runs)) replacements.set(prevLeaf.id, [makeLeaf(prevLeaf.id, prevLeaf.version + 1, candidate, prevLeaf.key)]);
  }
  if (nextLeaf) {
    const candidate = [...newNextHead, ...nextLeaf.runs.slice(1)];
    if (!runsEqual(candidate, nextLeaf.runs)) replacements.set(nextLeaf.id, [makeLeaf(nextLeaf.id, nextLeaf.version + 1, candidate, nextLeaf.key)]);
  }
  if (replacements.size === 0) return { built, changed: [] }; // genuine no-op (e.g. re-deleting a tombstone) — share everything, nothing changed

  const loOffset = at.fullStart - (prevLeaf?.summary.fullLen ?? 0);
  const hiOffset = at.fullStart + target.summary.fullLen + (nextLeaf?.summary.fullLen ?? 0);
  const newRoot = rootOver(rebuildAndSplit(root, 0, [[loOffset, hiOffset]], replacements));
  const changedLeaves = [...replacements.values()].flat();
  // changedChunks (single-step delta): the id of every leaf whose runs changed vs the
  // predecessor — the version-bumped target/seam-neighbor leaves + any fresh split-leaf
  // ids. This is EXACTLY `replacements.values().flat()`'s leaf ids, so it's complete:
  // no chunk whose runs changed is omitted (the projector's non-vacuity proof guards this).
  const changed = changedLeaves.map((l) => l.id);
  return { built: { root: newRoot, idIndex: indexLeaves(idIndex, changedLeaves), nextCounter: counter }, changed };
};

// ── Multi-leaf LIVENESS RANGE path-copy (+ revive fast path) ────────────────
//
// A delete only ever TOMBSTONES and a revive only ever resurrects tombstones
// (with the LWW liveness register): spliceRuns flips `deleted` on matching
// atoms and re-splits any run whose atoms end up with a mixed deleted flag — it
// never removes an atom, so a leaf's FULL length is unchanged by either liveness
// flip (chunkRuns packs leaves by full length). That means a range
// delete or undo-shaped revive spanning multiple leaves needs NO merge, NO
// rebalance, and NO split on the liveness side: each affected leaf is independently
// path-copied in place (same id, version+1), and every leaf outside the bounded
// affected regions is shared by reference, untouched. The one exception is the SINGLE leaf
// that also receives inserted content (`insert.after`'s own leaf, if any) — if the
// insert pushes IT past LEAF_TARGET, that one leaf still splits, reusing
// `splitBalanced`/`buildLeafReplacement` exactly like the single-leaf path
// does. No neighbor's boundary run is pulled into a window here (unlike the
// single-leaf path's seam re-canonicalization): a pure liveness flip can never
// need one — it doesn't change any atom's id or attrs, so whatever was or wasn't
// mergeable across a leaf boundary before the edit is unchanged by it, and
// run GROUPING across a leaf boundary is unobservable regardless
// (materialize/offsetOf/positionIdAt/blockAt/project never inspect Run-object
// boundaries, only per-atom content in order).
//
// Also covers the N=1 case — a delete confined to ONE leaf whose insert lands
// in a genuinely DIFFERENT, adjacent leaf (classically: a delete starting
// exactly at a chunk seam, so `after` = the live id right before it lives in
// the PREVIOUS leaf). `tryFastSplice`'s single-leaf `resolveTargetLeaf` declines
// that shape (content-leaf != delete-leaf reads as a multi-leaf span there),
// and it's a common, everyday edit — any edit landing on a chunk boundary — so
// this function does not special-case N>1; N=1 with content elsewhere falls out
// of the same range/content-leaf logic below for free. When N=1 and content (if
// any) lands in that SAME one leaf, `tryFastSplice` already succeeded and this
// function is never reached (see the `??` dispatch in `applySplice`).
//
// Documented narrow gap: if inserted content's ids happen to be ID-CONTIGUOUS
// with an ADJACENT, differently-processed leaf's boundary atom (e.g. same-peer
// content literally continuing a prior run right at a leaf seam), a merge a
// global recompress WOULD perform is not attempted here — the content-receiving
// leaf is spliced using only its OWN runs, not a window with its neighbor. No
// op generator in this repo can trigger this (inserted content always carries a
// brand-new peer/counter sequence — ops.ts/conformance.ts/spliceAt), so it
// cannot show up in the differential/fuzz gates; flagged here rather than
// silently assumed away. A real editor wanting this merge would need to extend
// the content-leaf's window the same way the single-leaf path does.
//
// Declines (→ rebuild-first), with a TAG naming which of these it was, when: any id is unknown, reviveIds resolve to a
// scattered non-contiguous leaf set (real undo revives produced from a contiguous
// delete resolve to a bounded leaf window), a leaf in the span is degenerate
// (empty), or `insert.after` cannot be resolved.

// Build the replacement leaf(ves) for a leaf whose runs became `newRuns`: a
// single leaf (same id, version+1) if it still fits LEAF_TARGET, or a BALANCED
// split (left keeps id, rest fresh — same policy as the single-leaf path's
// overflow handling) if inserted content pushed it over. Shared by every
// content-receiving leaf below (inside or outside the liveness range), and by the single-leaf
// path. The first piece keeps the leaf's order key; the further pieces take keys between it and
// `nextKey()`, the key of the leaf's old successor (asked only on a split).
//
// Where in that gap the room goes (`spacedKeys`): after the piece the next insert most likely
// splits. That is the piece holding this insert's anchor if the caret is held, and the piece
// holding its last position if the caret advances. When they differ, the keys' ages decide: a
// successor longer than the leaf's own key was made after it, by an earlier split here that kept
// the room above this leaf's key, so the caret was held; otherwise it advanced.
const buildLeafReplacement = (
  original: Leaf,
  newRuns: readonly Run[],
  counter: number,
  nextKey: () => string | undefined,
  insert: { readonly after: InsertRef; readonly content: readonly Run[] } | undefined,
): { leaves: Leaf[]; counter: number } => {
  if (atomCount(newRuns) <= LEAF_TARGET) return { leaves: [makeLeaf(original.id, original.version + 1, newRuns, original.key)], counter };
  const pieces = splitBalanced(newRuns, LEAF_TARGET);
  const upper = nextKey();
  const pieceOf = (id: InsertRef | undefined): number =>
    id === undefined ? -1 : id === "doc-start" ? 0 : pieces.findIndex((p) => p.some((r) => runContains(r, id) >= 0));
  const anchor = pieceOf(insert?.after), end = pieceOf(insert && lastInserted(insert.content));
  const held = upper !== undefined && upper.length > original.key.length;
  const room = anchor < 0 ? (end < 0 ? pieces.length - 1 : end) : end < 0 || held ? anchor : end;
  const keys = [original.key, ...spacedKeys(original.key, upper, pieces.length - 1, room)];
  const leaves =pieces.map((runs, i) => (i === 0 ? makeLeaf(original.id, original.version + 1, runs, original.key) : makeLeaf(`c${counter++}`, 0, runs, keys[i]!)));
  return { leaves, counter };
};

// The last position a splice inserts, if any.
const lastInserted = (content: readonly Run[]): PositionId | undefined => {
  const r = content[content.length - 1];
  return r === undefined ? undefined : atomOrTextIdAt(r, runLength(r) - 1);
};

const tryFastRangeDelete = (
  built: Built,
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  livenessId: Stamp | undefined,
  after: InsertRef,
  content: readonly Run[],
): FastEdit | Declined => {
  if (deleteIds.length === 0 && reviveIds.length === 0) return decline("no-liveness-range"); // the single-leaf path owns pure inserts
  const { root, idIndex, nextCounter } = built;
  const hasContent = content.length > 0;

  const touchedLeaves = new Set<Leaf>();
  for (const id of [...deleteIds, ...reviveIds]) {
    const leaf = leafOf(idIndex, id);
    if (!leaf) return decline("unknown-id"); // let rebuild-first sort it out
    touchedLeaves.add(leaf);
  }
  // NOTE: deliberately no `touchedLeaves.size <= 1` early return here. A delete
  // confined to ONE leaf whose insert lands in a genuinely DIFFERENT (adjacent)
  // leaf — e.g. a delete starting exactly at a chunk seam, so `after` = the live
  // id right before it lands in the PREVIOUS leaf — is a real, common shape
  // (any edit landing on a chunk boundary) that `tryFastSplice`'s single-leaf
  // `resolveTargetLeaf` correctly declines (content-leaf != delete-leaf reads as
  // a "multi-leaf span" there). This function already generalizes to N liveness
  // leaves plus an optional separate content leaf, so N=1 (a single delete-leaf
  // with content elsewhere) falls out of the SAME logic below for free — no
  // separate case needed. When N=1 AND content (if any) lands in that same one
  // leaf, `tryFastSplice` already succeeded and this function is never reached
  // (see the `??` dispatch in `applySplice`), so there's no redundant work.
  // In document order, by full start. Two located leaves are neighbours exactly when one starts
  // where the other ends: only a leaf alone in an empty document has no full length.
  const located = [...touchedLeaves].map((l) => locate(root, l.key)).sort((a, b) => a.fullStart - b.fullStart);
  const adjacent = (a: Located, b: Located): boolean => b.fullStart === a.fullStart + a.leaf.summary.fullLen;
  if (reviveIds.length > 0 && located.some((l, i) => i > 0 && !adjacent(located[i - 1]!, l))) {
    return decline("scattered-revive"); // keep the true fallback for shapes undo's contiguous delete cannot produce
  }
  // Only leaves that own an explicit liveness id need splicing. Live-contiguous
  // text can be far apart in full space because old tombstones sit between it;
  // walking that untouched gap made an ordinary revise scale with document history.
  const livenessLeaves = located.map((l) => l.leaf);
  // No known client: a zero-run leaf only ever exists ALONE, in an empty document (`chunkRuns`'s last line),
  // and then it owns no position id for `deleteIds`/`reviveIds` to resolve to. Kept as a defensive
  // guard and declared as one -- see the reason table above on why the dead-code rule
  // does not reach a decline branch inside a fast path.
  if (livenessLeaves.some((l) => l.runs.length === 0)) return decline("degenerate-range-leaf");

  // Which ONE leaf (if any) receives the inserted content: `after`'s OWN leaf
  // (via the id index) decides it — never assumed from position, so whichever
  // leaf genuinely owns the id is found regardless of where within it it lives.
  let contentLeaf: Leaf | undefined;
  if (hasContent) {
    if (after === "doc-start") {
      if (located[0]!.fullStart !== 0) return decline("doc-start-outside-range"); // doc-start means absolute position 0 — inconsistent with a range that doesn't start there
      contentLeaf = livenessLeaves[0];
    } else {
      contentLeaf = leafOf(idIndex, after);
      if (!contentLeaf) return decline("unresolvable-after");
    }
  }

  // ONE key set for the whole op, shared by every leaf spliced below. Hoisted out of
  // the loops deliberately: this function is the only splice caller that runs the same
  // op against many run-lists, so it is the only one where keying per call would be
  // O(leaves x ids) -- see `spliceRunsWith` in ops.ts.
  const keys = livenessKeys(deleteIds, reviveIds);

  let counter = nextCounter;
  const replacements = new Map<ChunkId, readonly Leaf[]>();
  const replaced: Located[] = []; // the located originals of `replacements`, for the bounds
  const replace = (at: Located, newRuns: readonly Run[]): void => {
    if (runsEqual(newRuns, at.leaf.runs)) return; // genuinely untouched (e.g. an already-tombstoned gap leaf) — share
    const r = buildLeafReplacement(at.leaf, newRuns, counter, () => neighbour(at, 1)?.key, at.leaf === contentLeaf ? { after, content } : undefined);
    counter = r.counter;
    replacements.set(at.leaf.id, r.leaves);
    replaced.push(at);
  };

  for (const at of located) {
    const isContentLeaf = contentLeaf === at.leaf;
    replace(at, spliceRunsWith(at.leaf.runs, keys, livenessId, isContentLeaf ? after : "doc-start", isContentLeaf ? content : []));
  }
  if (contentLeaf && !touchedLeaves.has(contentLeaf)) {
    replace(locate(root, contentLeaf.key), spliceRunsWith(contentLeaf.runs, keys, livenessId, after, content));
  }

  if (replacements.size === 0) return { built, changed: [] }; // genuine no-op (e.g. re-deleting an already-fully-tombstoned range) — share everything, nothing changed

  // One full-offset range per run of neighbouring replaced leaves.
  replaced.sort((a, b) => a.fullStart - b.fullStart);
  const bounds: Array<[number, number]> = [];
  replaced.forEach((at, i) => {
    const end = at.fullStart + at.leaf.summary.fullLen;
    if (i > 0 && adjacent(replaced[i - 1]!, at)) bounds[bounds.length - 1]![1] = end;
    else bounds.push([at.fullStart, end]);
  });

  const newRoot = rootOver(rebuildAndSplit(root, 0, bounds, replacements));
  const changedLeaves = [...replacements.values()].flat();
  // changedChunks (single-step delta): the re-tombstoned range leaves + any content-leaf
  // split pieces — the id of every leaf whose runs changed vs the predecessor. Complete
  // by construction (every touched leaf is in `replacements`).
  const changed = changedLeaves.map((l) => l.id);
  return { built: { root: newRoot, idIndex: indexLeaves(idIndex, changedLeaves), nextCounter: counter }, changed };
};

// ── replaceRun ───────────────────────────────────────────────────────────────
//
// IN-PLACE content replacement of the single-position (atom) run identified by
// `id` — same position, same id, NOT an insert/delete (see RunStore.replaceRun's
// doc comment, store.ts). Unlike applySplice, this never changes any leaf's atom
// count, so there is no seam re-canonicalization and no split/merge to consider:
// locate the leaf via the id index (O(1)), splice the one run inside it, path-copy
// ONLY that leaf (id held, version+1) via `rebuildAndSplit` bounded to exactly that
// leaf's own full-offset range (so only its ancestor path is rebuilt — every other
// subtree, including its immediate seam neighbors, is shared by reference,
// untouched — the locality guarantee), and reindex.
const replaceRunInTree = (built: Built, id: PositionId, newRun: Run): { built: Built; changed: readonly ChunkId[] } => {
  const { root, idIndex, nextCounter } = built;
  const leaf = leafOf(idIndex, id);
  if (!leaf) throw new Error(`replaceRun: no run found with id ${id.peer}:${id.counter}`);

  const runs = leafRuns(leaf);
  // idIndex maps every position (incl. mid-text-run atoms) to this leaf, so `id` may
  // land inside a text run whose startId != id — match by containment, not position 0,
  // so a mid-text-run id yields the correct "text run not supported" error (below),
  // not a misleading "no run found".
  const idx = runs.findIndex((r) => {
    if (r.kind === "text") return r.startId.peer === id.peer && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length;
    return pidEquals(atomOrTextIdAt(r, 0), id);
  });
  if (idx === -1) throw new Error(`replaceRun: no run found with id ${id.peer}:${id.counter}`);
  const oldRun = runs[idx]!;
  if (oldRun.kind === "text") {
    throw new Error(`replaceRun: only single-position runs (marker/island/inline-object) are supported; got a text run at ${id.peer}:${id.counter}`);
  }
  if (newRun.kind === "text" || runLength(newRun) !== 1) {
    throw new Error(`replaceRun: newRun must be a single-position atom (marker/island/inline-object), not text or multi-position (got ${newRun.kind}, len ${runLength(newRun)})`);
  }
  if (!pidEquals(atomOrTextIdAt(newRun, 0), id)) {
    throw new Error(`replaceRun: newRun's id must equal the replaced run's id (${id.peer}:${id.counter})`);
  }

  const newRuns = runs.slice();
  newRuns[idx] = newRun;
  const newLeaf = makeLeaf(leaf.id, leaf.version + 1, newRuns, leaf.key);
  const replacements = new Map<ChunkId, readonly Leaf[]>([[leaf.id, [newLeaf]]]);

  const loOffset = locate(root, leaf.key).fullStart;
  const hiOffset = loOffset + leaf.summary.fullLen; // newRun occupies the same 1 full position — leaf width is unchanged
  // never actually splits (no atom-count change), but stays consistent with the other path-copy call sites
  const newRoot = rootOver(rebuildAndSplit(root, 0, [[loOffset, hiOffset]], replacements));
  // changedChunks: the single path-copied leaf holding `id` (version-bumped). Note this is
  // the CHUNK (leaf) id — `newLeaf.id` — NOT the position id `id`; an inline `[id]`
  // would conflate the two, but changedChunks is typed `ChunkId[]` and the projector keys
  // its cache by chunk id, so the leaf id is the correct (and only type-correct) value.
  return { built: { root: newRoot, idIndex: indexLeaves(idIndex, [newLeaf]), nextCounter }, changed: [newLeaf.id] };
};

// ── Factory ──────────────────────────────────────────────────────────────────

// `epoch` is a whole-store monotonic sequence number (+1 per applySplice/replaceRun; base
// = 0) — NOT a leaf version — so the projector can detect whether this store is the
// immediate successor of the one it last projected (contiguous epoch ⇒ the single-step
// `changed` delta is valid) or whether a version was skipped (⇒ fall back to the O(chunks)
// version diff). `changed` is the single-step changedChunks delta computed by the
// transition that produced `built`: the ids of every leaf whose runs changed vs the
// predecessor store ([] on the base store / a no-op edit). No prev-chain retained — just
// this one array + the int epoch.
//
// `removed` is the single-step removedChunks delta: the predecessor's leaf ids this store no longer
// holds. Only the rebuild-first fallback can produce one (it repacks every leaf, reusing the
// predecessor's ids by position, so a repack into fewer leaves retires the trailing ids). The fast
// paths and replaceRun never do: each replaces a leaf by a list whose first leaf keeps its id.
const makeStore = (built: Built, epoch: number, changed: readonly ChunkId[], prevLineage: symbol | undefined, removed: readonly ChunkId[] = []): RunStore => {
  const { root, idIndex, nextCounter } = built;
  const lineage = Symbol("store"); // process-unique identity for THIS store version
  const chunkOf = (leaf: Leaf): Chunk => ({ id: leaf.id, version: leaf.version, runs: leaf.runs, liveLength: leaf.summary.liveLen });
  // A one-leaf memo of this (immutable) store's live and full starts: a bulk edit or mark query
  // asks `offsetOf`/`fullOffsetOf` for many ids of one leaf in a row, and pays one descent per
  // leaf rather than one per id.
  let memoLeaf: Leaf | undefined;
  let memoLiveStart = 0;
  let memoFullStart = 0;
  const locateLeaf = (leaf: Leaf): void => {
    if (leaf !== memoLeaf) {
      const at = locate(root, leaf.key);
      memoLiveStart = at.liveStart;
      memoFullStart = at.fullStart;
      memoLeaf = leaf;
    }
  };
  const liveStartOf = (leaf: Leaf): number => { locateLeaf(leaf); return memoLiveStart; };
  const fullStartOf = (leaf: Leaf): number => { locateLeaf(leaf); return memoFullStart; };
  const store: RunStore = {
    liveLength: () => root.summary.liveLen,
    fullLength: () => root.summary.fullLen,
    chunks: function* () {
      for (const leaf of leavesFrom(root)) yield chunkOf(leaf);
    },
    chunk: (id) => {
      const leaf = idIndex.chunks.get(id);
      return leaf === undefined ? undefined : chunkOf(leaf);
    },
    runs: function* () {
      for (const leaf of leavesFrom(root)) yield* leafRuns(leaf);
    },
    // Bounded counterpart to `runs()`: the id index finds the leaf holding `id`, a descent by its
    // key finds its path, and the walk goes forward from there. `runContains` (above) already carries
    // the "does this run hold this id" arithmetic (text peer+counter range vs atom equality),
    // so it's reused here rather than a second `runHolds` duplicating it.
    runsFrom: function* (id) {
      const leaf = leafOf(idIndex, id);
      if (leaf === undefined) return;
      let started = false;
      for (const next of leavesFrom(root, leaf.key)) {
        runsFromLeafVisits++;
        for (const r of leafRuns(next)) {
          if (!started) {
            if (runContains(r, id) < 0) continue; // skip earlier runs inside the arrival leaf
            started = true;
          }
          yield r;
        }
      }
    },
    liveIslands: () => liveIslands(root),
    positionIdAt: (o) => positionIdAt(root, o),
    offsetOf: (id) => offsetOf(idIndex, liveStartOf, id),
    fullOffsetOf: (id) => fullOffsetOf(idIndex, fullStartOf, id),
    isDeleted: (id) => isDeleted(idIndex, id),
    blockAt: (o) => blockAt(root, o),
    epoch: () => epoch,
    lineage,
    prevLineage,
    changedChunks: () => changed,
    removedChunks: () => removed,
    applySplice: (deleteIds, reviveIds, livenessId, after, content) => {
      const single = tryFastSplice(built, deleteIds, reviveIds, livenessId, after, content);
      if (!isDeclined(single)) return makeStore(single.built, epoch + 1, single.changed, lineage);
      const range = tryFastRangeDelete(built, deleteIds, reviveIds, livenessId, after, content);
      if (!isDeclined(range)) return makeStore(range.built, epoch + 1, range.changed, lineage);
      // Fallback (narrow — see tryFastSplice's and tryFastRangeDelete's own doc
      // comments for exactly which shapes each declines): flatten the whole tree
      // and let spliceRuns recompress it end-to-end, exactly as before path-copy
      // existed. Known clients are genuinely scattered revives, unknown ids,
      // degenerate empty-leaf windows, and disconnected insert-after/liveness
      // combinations. Undo/redo revives from contiguous deletes are NOT clients:
      // idIndex resolves those into the bounded leaf windows fast-pathed above.
      //
      // ONE report, carrying BOTH declines: the fallback is reached only when both fast paths
      // decline, and each tag was assigned at its own branch rather than re-derived here. The
      // composite is positional — `<tryFastSplice>+<tryFastRangeDelete>` — which is what tells
      // the two same-named tags apart. See the reason table above for the client of each pair.
      fallbackSink({ layer: "sumtree", reason: `${single.declined}+${range.declined}` });
      const leaves = [...leavesFrom(root)];
      const flat = leaves.flatMap((leaf) => [...leafRuns(leaf)]);
      const newRuns = spliceRuns(flat, deleteIds, reviveIds, livenessId, after, content);
      const newBuilt = buildTree(newRuns, leaves, nextCounter);
      const newLeaves = [...leavesFrom(newBuilt.root)];
      // changedChunks on this rare path: the ids of leaves whose runs actually changed vs
      // the predecessor. buildTree's positional reuse already encodes this — an unchanged
      // leaf keeps its (id, version); a changed leaf gets version+1; a brand-new leaf gets
      // a fresh id at version 0 — so the changed set is exactly "new id, or version bumped
      // vs the same-id predecessor leaf". This is the SAME predicate the projector's
      // O(chunks) version-diff fallback applies, so it's complete (nothing changed omitted)
      // AND bounded: a no-op or a locally-scoped edit that happens to route here reports
      // only what moved, not all leaves (which would blow the projector's bounded-dirty
      // budget — the design's "conservative all-ids superset" is correct but not bounded).
      const prevVersions = new Map<ChunkId, number>();
      for (const l of leaves) prevVersions.set(l.id, l.version);
      const changed = newLeaves.filter((l) => prevVersions.get(l.id) !== l.version).map((l) => l.id);
      for (const l of newLeaves) prevVersions.delete(l.id);
      return makeStore(newBuilt, epoch + 1, changed, lineage, [...prevVersions.keys()]);
    },
    replaceRun: (id, newRun) => {
      const { built: b, changed: c } = replaceRunInTree(built, id, newRun);
      return makeStore(b, epoch + 1, c, lineage);
    },
  };
  const frozen = Object.freeze(store);
  builtOf.set(frozen, built);
  return frozen;
};

// ── Checking a store's tree (tests) ──────────────────────────────────────────

// Every sumTree store's tree, for `debugCheckTree` only; a WeakMap, so it pins nothing.
const builtOf = new WeakMap<RunStore, Built>();

/** Test-only: checks every invariant of a sumTree store's tree and index, and throws naming the
 *  first one broken: keys strictly increase in document order and no two neighbours share a value
 *  (equal but for trailing "0"s), `lastKey` is the last child's key,
 *  summaries are folds, no node has more than FANOUT children, every leaf is at the same depth,
 *  and the index maps every chunk id and every position id to the leaf that holds it, and files
 *  nothing else: no span of a leaf outside the tree, no position twice. (The
 *  differential harness also checks offsetOf and isDeleted for every id against the oracle.)
 *  Undefined for any other store. */
export const debugCheckTree = (store: RunStore): { leaves: number; depth: number; maxKeyLength: number } | undefined => {
  const built = builtOf.get(store);
  if (built === undefined) return undefined;
  const fail = (what: string): never => { throw new Error(`sumtree invariant broken: ${what}`); };
  const sameSummary = (a: Summary, b: Summary): boolean =>
    a.liveLen === b.liveLen && a.fullLen === b.fullLen && a.markerCount === b.markerCount && a.islandCount === b.islandCount;
  let leaves = 0;
  let maxKeyLength = 0;
  let prevKey: string | undefined;
  let atoms = 0;
  const inTree = new Set<Leaf>();
  const walk = (node: Node): number => {
    if (node.kind === "leaf") {
      leaves++;
      maxKeyLength = Math.max(maxKeyLength, node.key.length);
      if (prevKey !== undefined && !(prevKey < node.key)) fail(`order key ${node.key} (chunk ${node.id}) does not follow ${prevKey}`);
      if (prevKey !== undefined && prevKey.replace(/0+$/, "") === node.key.replace(/0+$/, "")) fail(`order key ${node.key} has the value of ${prevKey}`);
      prevKey = node.key;
      if (!sameSummary(node.summary, foldRuns(node.runs))) fail(`chunk ${node.id}'s summary is not the fold of its runs`);
      if (built.idIndex.chunks.get(node.id) !== node) fail(`chunk ${node.id} is not indexed to its leaf`);
      for (const r of node.runs) for (let j = 0; j < runLength(r); j++) {
        const id = atomOrTextIdAt(r, j);
        if (leafOf(built.idIndex, id) !== node) fail(`${idKey(id)} is not indexed to its leaf ${node.id}`);
      }
      atoms += node.summary.fullLen;
      inTree.add(node);
      return 0;
    }
    if (node.children.length === 0 || node.children.length > FANOUT) fail(`an internal node has ${node.children.length} children`);
    const depths = new Set(node.children.map(walk));
    if (depths.size !== 1) fail("leaves at different depths");
    if (node.lastKey !== lastKeyOf(node.children[node.children.length - 1]!)) fail(`lastKey ${node.lastKey} is not its last child's`);
    if (!sameSummary(node.summary, foldNodes(node.children))) fail("an internal summary is not the fold of its children");
    return [...depths][0]! + 1;
  };
  const depth = walk(built.root);
  let filed = 0;
  for (const [key, spans] of idMapEntries(built.idIndex.spans)) for (const s of spans) {
    if (!inTree.has(s.leaf)) fail(`span ${key} [${s.lo}, ${s.hi}) names chunk ${s.leaf.id}, which is not in the tree`);
    filed += s.hi - s.lo;
  }
  if (filed !== atoms) fail(`the index files ${filed} positions for ${atoms} in the tree`);
  return { leaves, depth, maxKeyLength };
};

// A SumTree-backed RunStore over `runs`. Same shape as `arrayStore` — a drop-in
// backend (rider 3); validated bit-identical against arrayStore by the differential
// harness. Base store: epoch 0, no changed chunks (nothing preceded it).
export const sumTree = (runs: readonly Run[]): RunStore => makeStore(buildTree(runs, undefined, 0), 0, [], undefined);
