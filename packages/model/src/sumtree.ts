import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength as runLiveLength, type Run, type TextRun } from "./runs.js";
import { spliceRuns, type InsertRef } from "./ops.js";
import type { RunStore, Chunk, ChunkId } from "./store.js";

// ─────────────────────────────────────────────────────────────────────────────
// SumTree — a persistent (immutable, structurally-frozen) B+tree of run chunks.
//
// Leaves = chunks: a contiguous slice of the run array, a stable ChunkId and a
// version bumped when the leaf's runs change. Internal nodes carry a Summary fold
// over their children. A secondary ID index maps every position id to its leaf so
// offsetOf/isDeleted are O(1)+O(leaf). Reads (liveLength/fullLength O(1);
// positionIdAt/blockAt summary-guided O(log n)) are the M1 headline.
//
// applySplice is REBUILD-FIRST (spliceRuns → re-chunk → rebuild): provably
// bit-identical to arrayStore (same spliceRuns), O(n) per edit. See ADR 007.
// No classes — factory functions + frozen plain-data nodes.
// ─────────────────────────────────────────────────────────────────────────────

const FANOUT = 32; // internal-node child count
const LEAF_TARGET = 64; // target full positions (tombstones incl.) per leaf

export interface Summary {
  readonly liveLen: number; // sum of live positions
  readonly fullLen: number; // incl. tombstones
  readonly markerCount: number; // LIVE markers (blockAt short-circuit relies on this)
  readonly islandCount: number; // LIVE islands
}

// A leaf IS a Chunk (id + version + runs) plus a summary. Reached through leafRuns()
// so a leaf could later become a lazy handle (hydration stubbed — see ADR 007).
interface Leaf extends Chunk {
  readonly kind: "leaf";
  readonly summary: Summary;
}
interface Internal {
  readonly kind: "internal";
  readonly children: readonly Node[];
  readonly summary: Summary;
}
type Node = Leaf | Internal;

// Stub seam for lazy hydration: today a leaf's runs are inline.
const leafRuns = (leaf: Leaf): readonly Run[] => leaf.runs;

const idKey = (p: PositionId): string => `${p.agent}:${p.counter}`;

const atomOrTextIdAt = (r: Run, i: number): PositionId =>
  r.kind === "text" ? pid((r as TextRun).startId.agent, (r as TextRun).startId.counter + i) : r.id;

// Does this run cover `id`? (agent+counter range for text, id equality for atoms.)
const runContains = (r: Run, id: PositionId): { found: boolean; within: number } => {
  if (r.kind === "text") {
    const t = r as TextRun;
    if (t.startId.agent === id.agent) {
      const within = id.counter - t.startId.counter;
      if (within >= 0 && within < t.text.length) return { found: true, within };
    }
    return { found: false, within: 0 };
  }
  return pidEquals(r.id, id) ? { found: true, within: 0 } : { found: false, within: 0 };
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
// Text runs longer than the target are split at position boundaries — unobservable
// (see ADR 007); applySplice re-merges via spliceRuns' recompress.
const chunkRuns = (runs: readonly Run[], target: number): Run[][] => {
  const norm: Run[] = [];
  for (const r of runs) {
    if (r.kind === "text" && r.text.length > target) {
      for (let off = 0; off < r.text.length; off += target) {
        norm.push({ ...r, startId: pid(r.startId.agent, r.startId.counter + off), text: r.text.slice(off, off + target) });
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

// ── Leaf identity (rebuild-first positional reuse; see ADR 007) ──────────────

const runEqual = (a: Run, b: Run): boolean => {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if ((a.deleted ?? false) !== (b.deleted ?? false)) return false;
  if (a.kind === "text" && b.kind === "text") return pidEquals(a.startId, b.startId) && a.text === b.text && a.attrs === b.attrs;
  if (a.kind === "marker" && b.kind === "marker")
    return pidEquals(a.id, b.id) && a.markerType === b.markerType && a.attrs === b.attrs &&
      (a.parent === undefined) === (b.parent === undefined) && (a.parent === undefined || pidEquals(a.parent, b.parent!));
  return false; // islands / inline-objects: conservative (fall back to reference above)
};

const runsEqual = (a: readonly Run[], b: readonly Run[]): boolean =>
  a.length === b.length && a.every((r, i) => runEqual(r, b[i]!));

// ── Tree construction ────────────────────────────────────────────────────────

interface Built {
  readonly root: Node;
  readonly leaves: readonly Leaf[];
  readonly idIndex: ReadonlyMap<string, Leaf>;
  readonly leafStart: ReadonlyMap<ChunkId, number>;
  readonly nextCounter: number;
}

const buildTree = (runs: readonly Run[], prevLeaves: readonly Leaf[] | undefined, startCounter: number): Built => {
  const slices = chunkRuns(runs, LEAF_TARGET);
  let counter = startCounter;
  const leaves: Leaf[] = slices.map((slice, i) => {
    const prev = prevLeaves?.[i];
    let id: ChunkId;
    let version: number;
    if (prev) {
      id = prev.id;
      version = runsEqual(slice, prev.runs) ? prev.version : prev.version + 1;
    } else {
      id = `c${counter++}`;
      version = 0;
    }
    return Object.freeze({ kind: "leaf", id, version, runs: Object.freeze(slice.slice()), summary: foldRuns(slice) } satisfies Leaf);
  });

  // Bottom-up: pack nodes into groups of FANOUT until a single root.
  let level: Node[] = leaves;
  while (level.length > 1) {
    const next: Node[] = [];
    for (let i = 0; i < level.length; i += FANOUT) {
      const children = level.slice(i, i + FANOUT);
      next.push(Object.freeze({ kind: "internal", children: Object.freeze(children), summary: foldNodes(children) } satisfies Internal));
    }
    level = next;
  }
  const root = level[0]!; // chunkRuns guarantees ≥1 leaf

  // Secondary indexes: id → leaf (every id incl. tombstones); leaf → live start.
  const idIndex = new Map<string, Leaf>();
  const leafStart = new Map<ChunkId, number>();
  let acc = 0;
  for (const leaf of leaves) {
    leafStart.set(leaf.id, acc);
    for (const r of leafRuns(leaf)) {
      for (let i = 0; i < runLength(r); i++) idIndex.set(idKey(atomOrTextIdAt(r, i)), leaf);
    }
    acc += leaf.summary.liveLen;
  }

  return { root, leaves, idIndex, leafStart, nextCounter: counter };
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
  if (offset <= 0) return null;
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

// LIVE offset for a live id; collapse-point (live count before it) for a dead id.
// O(1) id-index lookup + O(leaf) in-leaf scan. null for unknown ids.
const offsetOf = (idIndex: ReadonlyMap<string, Leaf>, leafStart: ReadonlyMap<ChunkId, number>, id: PositionId): number | null => {
  const leaf = idIndex.get(idKey(id));
  if (!leaf) return null;
  const base = leafStart.get(leaf.id) ?? 0;
  let acc = 0;
  for (const r of leafRuns(leaf)) {
    const here = runContains(r, id);
    if (here.found) {
      if (r.deleted) return base + acc; // collapse point
      return r.kind === "text" ? base + acc + here.within : base + acc;
    }
    acc += runLiveLength(r);
  }
  return null; // unreachable: idIndex guarantees the id lives in this leaf
};

const isDeleted = (idIndex: ReadonlyMap<string, Leaf>, id: PositionId): boolean => {
  const leaf = idIndex.get(idKey(id));
  if (!leaf) return false;
  for (const r of leafRuns(leaf)) if (runContains(r, id).found) return r.deleted === true;
  return false;
};

function* iterLeaves(root: Node): Generator<Leaf> {
  if (root.kind === "leaf") {
    yield root;
    return;
  }
  for (const child of root.children) yield* iterLeaves(child);
}

// ── Factory ──────────────────────────────────────────────────────────────────

const makeStore = (built: Built): RunStore => {
  const { root, leaves, idIndex, leafStart, nextCounter } = built;
  const store: RunStore = {
    liveLength: () => root.summary.liveLen,
    fullLength: () => root.summary.fullLen,
    chunks: function* () {
      for (const leaf of leaves) yield { id: leaf.id, version: leaf.version, runs: leaf.runs } satisfies Chunk;
    },
    runs: function* () {
      for (const leaf of leaves) yield* leafRuns(leaf);
    },
    positionIdAt: (o) => positionIdAt(root, o),
    offsetOf: (id) => offsetOf(idIndex, leafStart, id),
    isDeleted: (id) => isDeleted(idIndex, id),
    blockAt: (o) => blockAt(root, o),
    applySplice: (deleteIds, after, content) => {
      const flat = [...iterLeaves(root)].flatMap((leaf) => [...leafRuns(leaf)]);
      const newRuns = spliceRuns(flat, deleteIds, after, content);
      return makeStore(buildTree(newRuns, leaves, nextCounter));
    },
  };
  return Object.freeze(store);
};

// A SumTree-backed RunStore over `runs`. Same shape as `arrayStore` — a drop-in
// backend (rider 3); validated bit-identical against arrayStore by the differential harness.
export const sumTree = (runs: readonly Run[]): RunStore => makeStore(buildTree(runs, undefined, 0));
