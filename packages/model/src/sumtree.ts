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
// applySplice is PATH-COPY for the single-leaf case (descend to the edited leaf,
// copy only the root→leaf path, share every sibling subtree by reference, local seam
// re-canonicalization at the ≤3 affected leaves, BALANCED split on overflow with the
// left half keeping the leaf's id and the right half(ves) getting fresh id(s) — see
// "Path-copy applySplice" below and ADR 007) and falls back to the original
// REBUILD-FIRST path (spliceRuns → re-chunk → rebuild, O(n)) only for multi-leaf
// spans (Task 4) — both provably bit-identical to arrayStore (same spliceRuns).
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
  readonly leafStart: ReadonlyMap<ChunkId, number>; // leaf → LIVE start offset
  readonly leafFullStart: ReadonlyMap<ChunkId, number>; // leaf → FULL (incl. tombstones) start offset
  readonly leafIndex: ReadonlyMap<ChunkId, number>; // leaf → position in `leaves` (left→right order)
  readonly nextCounter: number;
}

// Secondary indexes, shared by buildTree (fresh build) and the path-copy fast path
// (rebuilt over the new leaf set — O(leaves), acceptable per the task brief; only
// the tree nodes themselves are path-copied O(log n)).
const indexLeaves = (
  leaves: readonly Leaf[],
): Pick<Built, "idIndex" | "leafStart" | "leafFullStart" | "leafIndex"> => {
  const idIndex = new Map<string, Leaf>();
  const leafStart = new Map<ChunkId, number>();
  const leafFullStart = new Map<ChunkId, number>();
  const leafIndex = new Map<ChunkId, number>();
  let liveAcc = 0;
  let fullAcc = 0;
  leaves.forEach((leaf, i) => {
    leafStart.set(leaf.id, liveAcc);
    leafFullStart.set(leaf.id, fullAcc);
    leafIndex.set(leaf.id, i);
    for (const r of leafRuns(leaf)) {
      for (let j = 0; j < runLength(r); j++) idIndex.set(idKey(atomOrTextIdAt(r, j)), leaf);
    }
    liveAcc += leaf.summary.liveLen;
    fullAcc += leaf.summary.fullLen;
  });
  return { idIndex, leafStart, leafFullStart, leafIndex };
};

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

  return { root, leaves, ...indexLeaves(leaves), nextCounter: counter };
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
// exactly those unchanged counts always lands on a valid atom boundary. See ADR 007.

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
      const rightHead: Run = { ...r, startId: pid(r.startId.agent, r.startId.counter + remaining), text: r.text.slice(remaining) };
      return [left, [rightHead, ...runs.slice(i + 1)]];
    }
    throw new Error("splitAtomsAt: cannot split a non-text run mid-atom"); // unreachable: non-text runs are 1 atom
  }
  return [left, []];
};

const atomCount = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLength(r), 0);

// ── Leaf split (Task 3) ──────────────────────────────────────────────────────
//
// Split an oversized run list into BALANCED pieces (~target atoms each, none
// exceeding `target`) — NOT lopsided ("target keeps everything, overflow spills
// into a new leaf"). A balanced split never leaves an undersized leaf behind, which
// is why no merge/rebalance is ever needed elsewhere (deletes tombstone in place —
// ADR 006 — so a delete never shrinks a leaf either). The common case (a single
// keystroke overflowing an already-near-full leaf) yields exactly 2 pieces of ~half
// each; only a splice whose inserted content alone spans multiple leaf widths (a
// large paste) yields more than 2. Never splits a non-text run mid-atom (see
// splitAtomsAt) and never reissues an id — pieces are exact sub-slices of `runs`.
const splitBalanced = (runs: readonly Run[], target: number): Run[][] => {
  const total = atomCount(runs);
  const numPieces = Math.ceil(total / target); // >= 2, since callers only invoke this when total > target
  const pieceSize = Math.ceil(total / numPieces);
  const pieces: Run[][] = [];
  let rest: readonly Run[] = runs;
  for (let i = 0; i < numPieces - 1; i++) {
    const [left, right] = splitAtomsAt(rest, pieceSize);
    pieces.push(left);
    rest = right;
  }
  pieces.push(rest.slice());
  return pieces;
};

// Which single leaf does this edit touch? `after` only matters when inserting
// (content non-empty) — a pure delete's `after` is always "doc-start" (ops.ts
// omits `insert` entirely when there's no content to place), so it must NOT be used
// to locate a delete-only edit's leaf, or a delete elsewhere in the doc would be
// silently mis-targeted at leaf 0. Returns null (→ fallback) if the edit spans more
// than one leaf, references an unknown id, or touches nothing at all.
const resolveTargetLeaf = (
  idIndex: ReadonlyMap<string, Leaf>,
  leaves: readonly Leaf[],
  deleteIds: readonly PositionId[],
  after: InsertRef,
  hasContent: boolean,
): Leaf | null => {
  let target: Leaf | undefined;
  if (hasContent) {
    target = after === "doc-start" ? leaves[0] : idIndex.get(idKey(after));
    if (!target) return null;
  }
  for (const id of deleteIds) {
    const leaf = idIndex.get(idKey(id));
    if (!leaf) return null;
    if (target === undefined) target = leaf;
    else if (leaf !== target) return null; // multi-leaf span
  }
  return target ?? null;
};

// Rebuild only the nodes on the path(s) to the leaves in `replacements` (keyed by
// ChunkId → the ONE OR MORE leaves that replace it — more than one exactly when that
// leaf split), sharing every other subtree BY REFERENCE. `loOffset`/`hiOffset` (FULL,
// pre-edit offsets) bound the contiguous run of affected leaves so descent can prune
// non-overlapping children in O(FANOUT) per level without visiting their subtrees —
// real O(log n) path-copy, not an O(leaves) walk.
//
// Returns an ARRAY of replacement nodes for `node` (normally length 1) so a leaf
// split can propagate: an internal node whose children grew past FANOUT (from
// absorbing a new sibling leaf) splits itself the SAME way — balanced, into 2 new
// internal nodes — and returns both, so its own parent absorbs one extra child in
// turn. This is genuine multi-level propagation (not a fallback): FANOUT=32, so
// parent overflow needs ~32 accumulated leaf-splits to trigger, but when it does,
// this recursion handles it structurally with no special-casing — a grandparent that
// also overflows just recurses the same way one level up, and a root split is
// handled by the caller wrapping the returned array in a fresh root.
const rebuildAndSplit = (
  node: Node,
  nodeStart: number,
  loOffset: number,
  hiOffset: number,
  replacements: ReadonlyMap<ChunkId, readonly Leaf[]>,
): readonly Node[] => {
  const nodeEnd = nodeStart + node.summary.fullLen;
  if (nodeEnd <= loOffset || nodeStart >= hiOffset) return [node]; // no overlap — share
  if (node.kind === "leaf") return replacements.get(node.id) ?? [node];
  let acc = nodeStart;
  let changed = false;
  const newChildren: Node[] = [];
  for (const c of node.children) {
    const nc = rebuildAndSplit(c, acc, loOffset, hiOffset, replacements);
    acc += c.summary.fullLen;
    if (nc.length !== 1 || nc[0] !== c) changed = true;
    newChildren.push(...nc);
  }
  if (!changed) return [node]; // share — nothing under this node moved
  if (newChildren.length <= FANOUT) {
    return [Object.freeze({ kind: "internal", children: Object.freeze(newChildren), summary: foldNodes(newChildren) } satisfies Internal)];
  }
  // Parent overflow: split into 2 balanced internal nodes and propagate up.
  const mid = Math.ceil(newChildren.length / 2);
  const left = newChildren.slice(0, mid);
  const right = newChildren.slice(mid);
  return [
    Object.freeze({ kind: "internal", children: Object.freeze(left), summary: foldNodes(left) } satisfies Internal),
    Object.freeze({ kind: "internal", children: Object.freeze(right), summary: foldNodes(right) } satisfies Internal),
  ];
};

// Path-copy the single-leaf case: locate the target leaf (id index, O(1)), apply
// the run edit + local seam re-canonicalization, SPLIT the target leaf if the edit
// overflowed it (Task 3), path-copy the affected leaves (+ the new right leaf(s) on
// split), and rebuild only their ancestor nodes (splitting those too on FANOUT
// overflow — see rebuildAndSplit). Returns null (→ rebuild-first fallback) only for
// what isn't a clean single-leaf edit at all: multi-leaf spans, unknown ids, and
// degenerate (empty) neighbor leaves.
const tryFastSplice = (
  built: Built,
  deleteIds: readonly PositionId[],
  after: InsertRef,
  content: readonly Run[],
): Built | null => {
  const { root, leaves, idIndex, leafIndex, leafFullStart, nextCounter } = built;
  const hasContent = content.length > 0;
  const target = resolveTargetLeaf(idIndex, leaves, deleteIds, after, hasContent);
  if (!target) return null;

  const idx = leafIndex.get(target.id)!;
  const prevLeaf = idx > 0 ? leaves[idx - 1] : undefined;
  const nextLeaf = idx < leaves.length - 1 ? leaves[idx + 1] : undefined;
  if (target.runs.length === 0 || (prevLeaf && prevLeaf.runs.length === 0) || (nextLeaf && nextLeaf.runs.length === 0)) {
    return null; // degenerate empty leaf — let rebuild-first sort it out
  }

  // Seam re-canonicalization FIRST (merges cross-seam runs), THEN decide the split
  // boundary on the (possibly-merged) result — never the other way round, or a run
  // could straddle the split point and get double-counted/misplaced.
  const prevLastRun = prevLeaf ? prevLeaf.runs[prevLeaf.runs.length - 1]! : undefined;
  const nextFirstRun = nextLeaf ? nextLeaf.runs[0]! : undefined;
  const window: Run[] = [...(prevLastRun ? [prevLastRun] : []), ...target.runs, ...(nextFirstRun ? [nextFirstRun] : [])];
  const windowOut = spliceRuns(window, deleteIds, after, content);

  const prevAtoms = prevLastRun ? runLength(prevLastRun) : 0;
  const nextAtoms = nextFirstRun ? runLength(nextFirstRun) : 0;
  const [newPrevTail, rest] = splitAtomsAt(windowOut, prevAtoms);
  const [newTargetRuns, newNextHead] = splitAtomsAt(rest, atomCount(rest) - nextAtoms);

  let counter = nextCounter;
  const replacements = new Map<ChunkId, readonly Leaf[]>();

  if (atomCount(newTargetRuns) > LEAF_TARGET) {
    // Overflow: BALANCED split, not lopsided. The left/lower piece keeps the
    // target's ChunkId (version+1) — this is why untouched downstream leaves keep
    // their identity, only the split leaf + the new leaf(ves) change. Every further
    // piece gets a FRESH ChunkId from the store's monotonic counter, never reissued.
    const pieces = splitBalanced(newTargetRuns, LEAF_TARGET);
    const newTargetLeaves = pieces.map((runs, i) => {
      const frozenRuns = Object.freeze(runs);
      const id: ChunkId = i === 0 ? target.id : `c${counter++}`;
      const version = i === 0 ? target.version + 1 : 0;
      return Object.freeze({ kind: "leaf", id, version, runs: frozenRuns, summary: foldRuns(runs) } satisfies Leaf);
    });
    replacements.set(target.id, newTargetLeaves);
  } else if (!runsEqual(newTargetRuns, target.runs)) {
    const runs = Object.freeze(newTargetRuns);
    replacements.set(target.id, [Object.freeze({ kind: "leaf", id: target.id, version: target.version + 1, runs, summary: foldRuns(newTargetRuns) } satisfies Leaf)]);
  }
  if (prevLeaf) {
    const candidate = [...prevLeaf.runs.slice(0, -1), ...newPrevTail];
    if (!runsEqual(candidate, prevLeaf.runs)) {
      const runs = Object.freeze(candidate);
      replacements.set(prevLeaf.id, [Object.freeze({ kind: "leaf", id: prevLeaf.id, version: prevLeaf.version + 1, runs, summary: foldRuns(candidate) } satisfies Leaf)]);
    }
  }
  if (nextLeaf) {
    const candidate = [...newNextHead, ...nextLeaf.runs.slice(1)];
    if (!runsEqual(candidate, nextLeaf.runs)) {
      const runs = Object.freeze(candidate);
      replacements.set(nextLeaf.id, [Object.freeze({ kind: "leaf", id: nextLeaf.id, version: nextLeaf.version + 1, runs, summary: foldRuns(candidate) } satisfies Leaf)]);
    }
  }
  if (replacements.size === 0) return built; // genuine no-op (e.g. re-deleting a tombstone) — share everything

  const loOffset = leafFullStart.get((prevLeaf ?? target).id)!;
  const hiLeaf = nextLeaf ?? target;
  const hiOffset = leafFullStart.get(hiLeaf.id)! + hiLeaf.summary.fullLen;
  const newRootNodes = rebuildAndSplit(root, 0, loOffset, hiOffset, replacements);
  const newRoot: Node = newRootNodes.length === 1
    ? newRootNodes[0]!
    : Object.freeze({ kind: "internal", children: Object.freeze(newRootNodes), summary: foldNodes(newRootNodes) } satisfies Internal); // old root split — new root
  const newLeaves = [...iterLeaves(newRoot)];
  return { root: newRoot, leaves: newLeaves, ...indexLeaves(newLeaves), nextCounter: counter };
};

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
      const fast = tryFastSplice(built, deleteIds, after, content);
      if (fast) return makeStore(fast);
      // Fallback (multi-leaf spans and anything the fast path declines — see
      // resolveTargetLeaf): flatten the whole tree and let spliceRuns recompress it
      // end-to-end, exactly as before path-copy existed. Task 4 narrows this further
      // (multi-leaf RANGE deletes become a fast-path case too, still no merge).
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
