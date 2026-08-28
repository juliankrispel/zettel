import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength as runLiveLength, type IslandRun, type Run, type TextRun } from "./runs.js";
import { spliceRuns, spliceRunsWith, livenessKeys, type InsertRef } from "./ops.js";
import type { RunStore, Chunk, ChunkId } from "./store.js";
import { idMapFromEntries, type IdMap } from "./id-hamt.js";
import type { FallbackSink } from "./fallback.js";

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
// "Path-copy applySplice" below and ADR 007) AND for multi-leaf LIVENESS RANGES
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
// ADR 022 as amended (2026-08-03): naming those clients is necessary and not sufficient — the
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
// itself: that's derived O(1) from `summary.liveLen` only at the chunks() seam
// (Piece D.1), so leaf construction sites don't need to thread it through.
// Reached through leafRuns() so a leaf could later become a lazy handle
// (hydration stubbed — see ADR 007).
interface Leaf extends Omit<Chunk, "liveLength"> {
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

const livenessEq = (a: PositionId | undefined, b: PositionId | undefined): boolean =>
  (a === undefined) === (b === undefined) && (a === undefined || pidEquals(a, b!));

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

export interface Built {
  readonly root: Node;
  readonly leaves: readonly Leaf[];
  readonly idIndex: IdMap<Leaf>; // persistent HAMT (M2 Task 3) — path-copied, updated incrementally per edit
  readonly leafStart: readonly number[]; // leaf position → LIVE start offset (parallel to `leaves`)
  readonly leafFullStart: readonly number[]; // leaf position → FULL (incl. tombstones) start offset (parallel to `leaves`)
  readonly leafIndex: ReadonlyMap<ChunkId, number>; // leaf id → position in `leaves` (left→right order) — the bridge from id to array index
  readonly nextCounter: number;
}

// Flat leaf-maps (leafStart/leafFullStart/leafIndex) rebuilt over the FULL new
// leaf set every edit — O(leaves), B-lite, deliberately NOT persistent (see task
// brief: only the tree nodes and the idIndex HAMT need genuine path-copy sharing).
// leafStart/leafFullStart are plain number arrays indexed by leaf POSITION (not
// ChunkId) — ~10x cheaper per entry than a string-keyed Map, which matters since
// these are rebuilt from scratch every edit; leafIndex (ChunkId → position) is the
// bridge every ChunkId-keyed read site uses to get from a Leaf to its array slot.
const indexLeafMaps = (
  leaves: readonly Leaf[],
): Pick<Built, "leafStart" | "leafFullStart" | "leafIndex"> => {
  const leafStart: number[] = new Array(leaves.length);
  const leafFullStart: number[] = new Array(leaves.length);
  const leafIndex = new Map<ChunkId, number>();
  let liveAcc = 0;
  let fullAcc = 0;
  leaves.forEach((leaf, i) => {
    leafStart[i] = liveAcc;
    leafFullStart[i] = fullAcc;
    leafIndex.set(leaf.id, i);
    liveAcc += leaf.summary.liveLen;
    fullAcc += leaf.summary.fullLen;
  });
  return { leafStart, leafFullStart, leafIndex };
};

// Fresh (O(leaves*atoms)) idIndex build — used by buildTree (no previous version
// to incrementalize from) and the narrow rebuild-first fallback. Per-atom entries,
// same shape indexLeavesIncremental below produces, just built from scratch.
const indexLeavesFresh = (
  leaves: readonly Leaf[],
): Pick<Built, "idIndex" | "leafStart" | "leafFullStart" | "leafIndex"> => {
  const entries: [string, Leaf][] = [];
  for (const leaf of leaves) {
    for (const r of leafRuns(leaf)) {
      for (let j = 0; j < runLength(r); j++) entries.push([idKey(atomOrTextIdAt(r, j)), leaf]);
    }
  }
  return { idIndex: idMapFromEntries(entries), ...indexLeafMaps(leaves) };
};

// Test-only instrumentation: counts individual IdMap `.set` calls made by
// indexLeavesIncremental below, so tests can assert an edit updates O(edit)
// idIndex entries — the atoms of the CHANGED leaves only — rather than O(all
// leaves' atoms) (i.e. that the incremental path actually ran, not a disguised
// full rebuild). Not part of any public contract.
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
// length, not record length"). A content-only equality check (the differential harness's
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

// Incremental idIndex update (M2 Task 3, Step B — the win): start from the
// PREVIOUS version's HAMT and `.set` only the atoms belonging to `changedLeaves`
// (the leaves in a path-copy edit's `replacements` map, flattened — i.e. new
// split pieces, re-tombstoned range-delete leaves, or the one replaceRun leaf) to
// their new leaf object. Every atom in an UNCHANGED leaf keeps its existing HAMT
// entry (same Leaf reference) — untouched, shared with the previous version. Leaf
// maps still rebuild flat over the FULL new leaf set (B-lite, see indexLeafMaps).
const indexLeavesIncremental = (
  prevIdIndex: IdMap<Leaf>,
  changedLeaves: readonly Leaf[],
  allLeaves: readonly Leaf[],
): Pick<Built, "idIndex" | "leafStart" | "leafFullStart" | "leafIndex"> => {
  // ONE `setAll` for the whole edit, not one `set` per atom: a multi-leaf edit rewrites
  // thousands of entries and only the final map is ever observed, so per-atom wrapper
  // allocation is pure waste (see id-hamt.ts's `setAll`). The per-atom accounting stays
  // exactly as it was -- `idIndexSetCount` still counts atoms, so the O(edit) gates that
  // read it are unaffected.
  const entries = function* (): Generator<readonly [string, Leaf]> {
    for (const leaf of changedLeaves) {
      for (const r of leafRuns(leaf)) {
        for (let j = 0; j < runLength(r); j++) {
          idIndexSetCount++;
          yield [idKey(atomOrTextIdAt(r, j)), leaf] as const;
        }
      }
    }
  };
  return { idIndex: prevIdIndex.setAll(entries()), ...indexLeafMaps(allLeaves) };
};

const buildTree = (runs: readonly Run[], prevLeaves: readonly Leaf[] | undefined, startCounter: number): Built => {
  buildTreeCount++;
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

  return { root, leaves, ...indexLeavesFresh(leaves), nextCounter: counter };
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

// Every LIVE top-level island in document order. Output-sensitive via islandCount: a zero root
// returns without entering a leaf; otherwise only positive branches are descended. A positive
// leaf may contain neighbouring non-island runs, bounded by LEAF_TARGET, so work is proportional
// to the island-bearing tree frontier rather than the surrounding record.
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
// O(1) id-index lookup + O(1) leafIndex bridge + O(leaf) in-leaf scan. null for
// unknown ids.
const offsetOf = (
  idIndex: IdMap<Leaf>,
  leafIndex: ReadonlyMap<ChunkId, number>,
  leafStart: readonly number[],
  id: PositionId,
): number | null => {
  const leaf = idIndex.get(idKey(id));
  if (!leaf) return null;
  const base = leafStart[leafIndex.get(leaf.id)!] ?? 0;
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

const isDeleted = (idIndex: IdMap<Leaf>, id: PositionId): boolean => {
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

// ── The rebuild-first fallback, and how it announces itself ─────────────────
//
// ADR 022 as amended (docs/decisions/022-keypress-derived-state-locality.md): a layer with a
// recompute-from-scratch path must not only NAME the known clients of that path, it must COUNT its
// invocations through a sink a test can observe. The audit
// (docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md, row 11) scored this layer's
// NAMING as the reference case; this is the counter that makes the naming falsifiable.
//
// ONE fallback site (`applySplice`'s rebuild-first path), so ONE report per applySplice — never
// two. Unlike `projector.ts`, whose three passes hold three INDEPENDENT fast paths and therefore
// pay up to three separate costs per project(), the two fast paths here are ALTERNATIVES guarding
// a single O(record) body: `tryFastSplice ?? tryFastRangeDelete`. Reporting twice would claim two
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
// | `unresolvable-after+no-liveness-range`     | a pure insert whose `after` id is not in this store. NOT a rebase artifact — `ops.ts:138-140` calls this "Unreachable for well-formed ops, since tombstones guarantee any id that was ever present is still present", so its standing is the same as `unknown-id` below: cross-document, truncated or corrupted input. **On this input `spliceRuns` silently DROPS the inserted content** (it emits content only at doc-start or beside a matching atom, ops.ts:135-141); `arrayStore` does the same, so the drop is the model's semantics and not the fallback's. Pinned by the two controls in sumtree-fallback.test.ts, which assert the resulting document against the arrayStore oracle, not only the reason |
// | `unresolvable-after+unresolvable-after`    | the same, carrying a liveness range as well (delete-and-insert in one op). Half-applies: the delete lands, the insert is dropped |
// | `unknown-id+unknown-id`                    | a delete/revive naming a position this store has never seen — corrupted or cross-document input |
// | `multi-leaf-span+scattered-revive`         | a revive whose ids resolve to a NON-CONTIGUOUS leaf set. Undo of a contiguous delete does NOT reach here (that is the bounded window `tryFastRangeDelete` fast-paths); a selective/partial undo, or a revive assembled from several old deletes, does |
// | `multi-leaf-span+after-unattributable`     | a delete in one leaf with the insert landing after an id in a leaf that is neither the range nor its immediate neighbours — a single op whose delete and insert are far apart |
// | `multi-leaf-span+doc-start-outside-range`  | the same shape with `after = "doc-start"`: an insert at absolute position 0 combined with a delete range that does not start in leaf 0 |
// | `degenerate-empty-leaf+no-liveness-range`  | the FIRST insert into an EMPTY document. `chunkRuns` emits one zero-run leaf for an empty run list (:138), and that is the only way a zero-run leaf can exist — `spliceRuns` tombstones in place and never removes an atom, so no edit can empty a populated leaf. Cheap here by construction (the "whole record" being rebuilt is nothing), but real: a brand-new record's first keystroke takes it |
// | `empty-edit+no-liveness-range`             | a splice with no ids and no content — a genuine no-op, which currently pays a full rebuild to produce an identical tree. No op generator in this repo emits one (`spliceAt` always carries ids or content); recorded because it is reachable through the public `RunStore.applySplice`, not because anything calls it |
//
// TWO tags below have NO client and are kept as defensive guards, declared rather than assumed
// away: `degenerate-range-leaf` (:853) and `degenerate-neighbour-leaf` (:858). Both require a
// zero-run leaf that has NEIGHBOURS or that OWNS a position id, and by the `chunkRuns` argument
// above a zero-run leaf only ever exists alone, in an empty document, holding no ids. ADR 022's
// dead-code corollary does not reach them: it retires a FALLBACK no input can reach, and this
// layer's fallback is reached by eight distinct shapes above. These are branches INSIDE a fast
// path whose job is to hand a shape it cannot attribute to a slower path that can — the safety
// margin, not the fallback.
//
// Injected module-level (not per store), so a gate can observe every store in the process with one
// call — the same shape as `debugSetFallbackSinkForTest` in `packages/projection/src/projector.ts`
// and `tools/newsprint/web/threads.ts`, and as `debugBuildTreeCount` right here in this file.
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
  idIndex: IdMap<Leaf>,
  leaves: readonly Leaf[],
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  after: InsertRef,
  hasContent: boolean,
): Leaf | Declined => {
  let target: Leaf | undefined;
  if (hasContent) {
    target = after === "doc-start" ? leaves[0] : idIndex.get(idKey(after));
    if (!target) return decline("unresolvable-after");
  }
  for (const id of [...deleteIds, ...reviveIds]) {
    const leaf = idIndex.get(idKey(id));
    if (!leaf) return decline("unknown-id");
    if (target === undefined) target = leaf;
    else if (leaf !== target) return decline("multi-leaf-span");
  }
  return target ?? decline("empty-edit"); // no ids and no content: nothing to locate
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
// root split is handled by the caller wrapping the returned array in a fresh root.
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
  // Parent overflow: pack into ceil(len/FANOUT) BALANCED groups (same policy as
  // buildTree's bottom-up packing and splitBalanced's leaf split), not a fixed
  // 2-way cut — a 2-way cut alone can still exceed FANOUT per half when a single
  // splice's split fan-out (splitBalanced, e.g. a large paste) adds many more
  // than one extra child at once.
  const numGroups = Math.ceil(newChildren.length / FANOUT);
  const groupSize = Math.ceil(newChildren.length / numGroups);
  const groups: Node[] = [];
  for (let i = 0; i < newChildren.length; i += groupSize) {
    const group = newChildren.slice(i, i + groupSize);
    groups.push(Object.freeze({ kind: "internal", children: Object.freeze(group), summary: foldNodes(group) } satisfies Internal));
  }
  return groups;
};

// Path-copy the single-leaf case: locate the target leaf (id index, O(1)), apply
// the run edit + local seam re-canonicalization, SPLIT the target leaf if the edit
// overflowed it (Task 3), path-copy the affected leaves (+ the new right leaf(s) on
// split), and rebuild only their ancestor nodes (splitting those too on FANOUT
// overflow — see rebuildAndSplit). Returns null (→ rebuild-first fallback) only for
// what isn't a clean single-leaf edit at all: multi-leaf spans, unknown ids, and
// degenerate (empty) neighbor leaves. Every decline carries its own TAG rather than a
// bare null -- see "The rebuild-first fallback, and how it announces itself" above.
const tryFastSplice = (
  built: Built,
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  livenessId: PositionId | undefined,
  after: InsertRef,
  content: readonly Run[],
): FastEdit | Declined => {
  const { root, leaves, idIndex, leafIndex, leafFullStart, nextCounter } = built;
  const hasContent = content.length > 0;
  const target = resolveTargetLeaf(idIndex, leaves, deleteIds, reviveIds, after, hasContent);
  if (isDeclined(target)) return target;

  const idx = leafIndex.get(target.id)!;
  const prevLeaf = idx > 0 ? leaves[idx - 1] : undefined;
  const nextLeaf = idx < leaves.length - 1 ? leaves[idx + 1] : undefined;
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
  if (replacements.size === 0) return { built, changed: [] }; // genuine no-op (e.g. re-deleting a tombstone) — share everything, nothing changed

  const loOffset = leafFullStart[leafIndex.get((prevLeaf ?? target).id)!]!;
  const hiLeaf = nextLeaf ?? target;
  const hiOffset = leafFullStart[leafIndex.get(hiLeaf.id)!]! + hiLeaf.summary.fullLen;
  const newRootNodes = rebuildAndSplit(root, 0, loOffset, hiOffset, replacements);
  const newRoot: Node = newRootNodes.length === 1
    ? newRootNodes[0]!
    : Object.freeze({ kind: "internal", children: Object.freeze(newRootNodes), summary: foldNodes(newRootNodes) } satisfies Internal); // old root split — new root
  const newLeaves = [...iterLeaves(newRoot)];
  const changedLeaves = [...replacements.values()].flat();
  // changedChunks (single-step delta): the id of every leaf whose runs changed vs the
  // predecessor — the version-bumped target/seam-neighbor leaves + any fresh split-leaf
  // ids. This is EXACTLY `replacements.values().flat()`'s leaf ids, so it's complete:
  // no chunk whose runs changed is omitted (the projector's non-vacuity proof guards this).
  const changed = changedLeaves.map((l) => l.id);
  return { built: { root: newRoot, leaves: newLeaves, ...indexLeavesIncremental(idIndex, changedLeaves, newLeaves), nextCounter: counter }, changed };
};

// ── Multi-leaf LIVENESS RANGE path-copy (Task 4 + revive fast path) ─────────
//
// A delete only ever TOMBSTONES and a revive only ever resurrects tombstones
// (ADR 006 + the LWW liveness register): spliceRuns flips `deleted` on matching
// atoms and re-splits any run whose atoms end up with a mixed deleted flag — it
// never removes an atom, so a leaf's FULL length is unchanged by either liveness
// flip (chunkRuns packs leaves by full length — see ADR 007). That means a range
// delete or undo-shaped revive spanning multiple leaves needs NO merge, NO
// rebalance, and NO split on the liveness side: each affected leaf is independently
// path-copied in place (same id, version+1), and every leaf outside the bounded
// window is shared by reference, untouched. The one exception is the SINGLE leaf
// that also receives inserted content (`insert.after`'s own leaf, if any) — if the
// insert pushes IT past LEAF_TARGET, that one leaf still splits, reusing
// `splitBalanced`/`buildLeafReplacement` exactly like the single-leaf path
// (Task 3). No neighbor's boundary run is pulled into a window here (unlike the
// single-leaf path's seam re-canonicalization): a pure liveness flip can never
// need one — it doesn't change any atom's id or attrs, so whatever was or wasn't
// mergeable across a leaf boundary before the edit is unchanged by it, and per
// ADR 007 run GROUPING across a leaf boundary is unobservable regardless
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
// of the same prev/range/next logic below for free. When N=1 and content (if
// any) lands in that SAME one leaf, `tryFastSplice` already succeeded and this
// function is never reached (see the `??` dispatch in `applySplice`).
//
// Documented narrow gap: if inserted content's ids happen to be ID-CONTIGUOUS
// with an ADJACENT, differently-processed leaf's boundary atom (e.g. same-agent
// content literally continuing a prior run right at a leaf seam), a merge a
// global recompress WOULD perform is not attempted here — the content-receiving
// leaf is spliced using only its OWN runs, not a window with its neighbor. No
// op generator in this repo can trigger this (inserted content always carries a
// brand-new agent/counter sequence — ops.ts/conformance.ts/spliceAt), so it
// cannot show up in the differential/fuzz gates; flagged here rather than
// silently assumed away. A real editor wanting this merge would need to extend
// the content-leaf's window the same way the single-leaf path does.
//
// Declines (→ rebuild-first), with a TAG naming which of these it was, when: any id is unknown, reviveIds resolve to a
// scattered non-contiguous leaf set (real undo revives produced from a contiguous
// delete resolve to a bounded leaf window), a leaf in the span is degenerate
// (empty), or `insert.after` lands in a leaf this function can't attribute to
// prev/range/next (an exotic, disconnected after/delete/revive combination).

// Build the replacement leaf(ves) for a leaf whose runs became `newRuns`: a
// single leaf (same id, version+1) if it still fits LEAF_TARGET, or a BALANCED
// split (left keeps id, rest fresh — same policy as the single-leaf path's
// overflow handling) if inserted content pushed it over. Shared by every
// content-receiving leaf below (prev / a range leaf / next).
const buildLeafReplacement = (
  originalId: ChunkId,
  originalVersion: number,
  newRuns: readonly Run[],
  counter: number,
): { leaves: Leaf[]; counter: number } => {
  if (atomCount(newRuns) > LEAF_TARGET) {
    const pieces = splitBalanced(newRuns, LEAF_TARGET);
    const leaves = pieces.map((runs, i) => {
      const frozenRuns = Object.freeze(runs);
      const id: ChunkId = i === 0 ? originalId : `c${counter++}`;
      const version = i === 0 ? originalVersion + 1 : 0;
      return Object.freeze({ kind: "leaf", id, version, runs: frozenRuns, summary: foldRuns(runs) } satisfies Leaf);
    });
    return { leaves, counter };
  }
  const runs = Object.freeze(newRuns.slice());
  return {
    leaves: [Object.freeze({ kind: "leaf", id: originalId, version: originalVersion + 1, runs, summary: foldRuns(newRuns) } satisfies Leaf)],
    counter,
  };
};

const tryFastRangeDelete = (
  built: Built,
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  livenessId: PositionId | undefined,
  after: InsertRef,
  content: readonly Run[],
): FastEdit | Declined => {
  if (deleteIds.length === 0 && reviveIds.length === 0) return decline("no-liveness-range"); // the single-leaf path owns pure inserts
  const { root, leaves, idIndex, leafIndex, leafFullStart, nextCounter } = built;
  const hasContent = content.length > 0;

  const touchedLeaves = new Set<Leaf>();
  for (const id of [...deleteIds, ...reviveIds]) {
    const leaf = idIndex.get(idKey(id));
    if (!leaf) return decline("unknown-id"); // let rebuild-first sort it out
    touchedLeaves.add(leaf);
  }
  // NOTE: deliberately no `touchedLeaves.size <= 1` early return here. A delete
  // confined to ONE leaf whose insert lands in a genuinely DIFFERENT (adjacent)
  // leaf — e.g. a delete starting exactly at a chunk seam, so `after` = the live
  // id right before it lands in the PREVIOUS leaf — is a real, common shape
  // (any edit landing on a chunk boundary) that `tryFastSplice`'s single-leaf
  // `resolveTargetLeaf` correctly declines (content-leaf != delete-leaf reads as
  // a "multi-leaf span" there). This function already generalizes to N range
  // leaves plus an optional prev/next content leaf, so N=1 (a single delete-leaf
  // with content elsewhere) falls out of the SAME logic below for free — no
  // separate case needed. When N=1 AND content (if any) lands in that same one
  // leaf, `tryFastSplice` already succeeded and this function is never reached
  // (see the `??` dispatch in `applySplice`), so there's no redundant work.
  const indices = [...touchedLeaves].map((l) => leafIndex.get(l.id)!).sort((a, b) => a - b);
  if (reviveIds.length > 0 && indices[indices.length - 1]! - indices[0]! + 1 !== indices.length) {
    return decline("scattered-revive"); // keep the true fallback for shapes undo's contiguous delete cannot produce
  }
  const loIdx = Math.min(...indices);
  const hiIdx = Math.max(...indices);
  // Every leaf spanned, even one with no deleteIds of its own (an already-fully-
  // tombstoned gap leaf) — its own splice below is then a genuine no-op, detected
  // via runsEqual and left shared, at no extra cost beyond the harmless call.
  const rangeLeaves = leaves.slice(loIdx, hiIdx + 1);
  // No known client: a zero-run leaf only ever exists ALONE, in an empty document (`chunkRuns`, :138),
  // and then it owns no position id for `deleteIds`/`reviveIds` to resolve to. Kept as a defensive
  // guard and declared as one -- see the reason table above on why ADR 022's dead-code corollary
  // does not reach a decline branch inside a fast path.
  if (rangeLeaves.some((l) => l.runs.length === 0)) return decline("degenerate-range-leaf");

  const prevLeaf = loIdx > 0 ? leaves[loIdx - 1] : undefined;
  const nextLeaf = hiIdx < leaves.length - 1 ? leaves[hiIdx + 1] : undefined;
  // Same argument, same standing: a zero-run leaf alone in an empty document has no neighbours.
  if ((prevLeaf && prevLeaf.runs.length === 0) || (nextLeaf && nextLeaf.runs.length === 0)) return decline("degenerate-neighbour-leaf");

  // Which ONE leaf (if any) receives the inserted content: `after`'s OWN leaf
  // (via the id index) decides it — never assumed from position, so whichever
  // leaf genuinely owns the id is found regardless of where within it it lives.
  let contentTarget: { kind: "prev" | "next" } | { kind: "range"; index: number } | undefined;
  if (hasContent) {
    if (after === "doc-start") {
      if (loIdx !== 0) return decline("doc-start-outside-range"); // doc-start means absolute position 0 — inconsistent with a range that doesn't start there
      contentTarget = { kind: "range", index: 0 };
    } else {
      const afterLeaf = idIndex.get(idKey(after));
      if (!afterLeaf) return decline("unresolvable-after");
      if (afterLeaf === prevLeaf) contentTarget = { kind: "prev" };
      else if (afterLeaf === nextLeaf) contentTarget = { kind: "next" };
      else {
        const idx = rangeLeaves.indexOf(afterLeaf);
        if (idx === -1) return decline("after-unattributable"); // `after` lives somewhere this function can't attribute — narrow fallback
        contentTarget = { kind: "range", index: idx };
      }
    }
  }

  // ONE key set for the whole op, shared by every leaf spliced below. Hoisted out of
  // the loops deliberately: this function is the only splice caller that runs the same
  // op against many run-lists, so it is the only one where keying per call would be
  // O(leaves x ids) -- see `spliceRunsWith` in ops.ts.
  const keys = livenessKeys(deleteIds, reviveIds);

  let counter = nextCounter;
  const replacements = new Map<ChunkId, readonly Leaf[]>();
  let loOffset = Infinity;
  let hiOffset = -Infinity;
  const noteBounds = (leaf: Leaf): void => {
    const start = leafFullStart[leafIndex.get(leaf.id)!]!;
    loOffset = Math.min(loOffset, start);
    hiOffset = Math.max(hiOffset, start + leaf.summary.fullLen);
  };

  rangeLeaves.forEach((leaf, i) => {
    const isContentLeaf = contentTarget?.kind === "range" && contentTarget.index === i;
    const newRuns = spliceRunsWith(leaf.runs, keys, livenessId, isContentLeaf ? after : "doc-start", isContentLeaf ? content : []);
    if (runsEqual(newRuns, leaf.runs)) return; // genuinely untouched (e.g. an already-tombstoned gap leaf) — share
    const replaced = buildLeafReplacement(leaf.id, leaf.version, newRuns, counter);
    counter = replaced.counter;
    replacements.set(leaf.id, replaced.leaves);
    noteBounds(leaf);
  });

  if (contentTarget?.kind === "prev" && prevLeaf) {
    const newRuns = spliceRunsWith(prevLeaf.runs, keys, livenessId, after, content); // no deleteIds of its own — prevLeaf ∉ touchedLeaves by construction
    if (!runsEqual(newRuns, prevLeaf.runs)) {
      const replaced = buildLeafReplacement(prevLeaf.id, prevLeaf.version, newRuns, counter);
      counter = replaced.counter;
      replacements.set(prevLeaf.id, replaced.leaves);
      noteBounds(prevLeaf);
    }
  }
  if (contentTarget?.kind === "next" && nextLeaf) {
    const newRuns = spliceRunsWith(nextLeaf.runs, keys, livenessId, after, content);
    if (!runsEqual(newRuns, nextLeaf.runs)) {
      const replaced = buildLeafReplacement(nextLeaf.id, nextLeaf.version, newRuns, counter);
      counter = replaced.counter;
      replacements.set(nextLeaf.id, replaced.leaves);
      noteBounds(nextLeaf);
    }
  }

  if (replacements.size === 0) return { built, changed: [] }; // genuine no-op (e.g. re-deleting an already-fully-tombstoned range) — share everything, nothing changed

  const newRootNodes = rebuildAndSplit(root, 0, loOffset, hiOffset, replacements);
  const newRoot: Node = newRootNodes.length === 1
    ? newRootNodes[0]!
    : Object.freeze({ kind: "internal", children: Object.freeze(newRootNodes), summary: foldNodes(newRootNodes) } satisfies Internal); // old root split — new root
  const newLeaves = [...iterLeaves(newRoot)];
  const changedLeaves = [...replacements.values()].flat();
  // changedChunks (single-step delta): the re-tombstoned range leaves + any content-leaf
  // split pieces — the id of every leaf whose runs changed vs the predecessor. Complete
  // by construction (every touched leaf is in `replacements`).
  const changed = changedLeaves.map((l) => l.id);
  return { built: { root: newRoot, leaves: newLeaves, ...indexLeavesIncremental(idIndex, changedLeaves, newLeaves), nextCounter: counter }, changed };
};

// ── replaceRun (Task 5) ──────────────────────────────────────────────────────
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
  const { root, idIndex, leafIndex, leafFullStart, nextCounter } = built;
  const leaf = idIndex.get(idKey(id));
  if (!leaf) throw new Error(`replaceRun: no run found with id ${id.agent}:${id.counter}`);

  const runs = leafRuns(leaf);
  // idIndex maps every position (incl. mid-text-run atoms) to this leaf, so `id` may
  // land inside a text run whose startId != id — match by containment, not position 0,
  // so a mid-text-run id yields the correct "text run not supported" error (below),
  // not a misleading "no run found".
  const idx = runs.findIndex((r) => {
    if (r.kind === "text") return r.startId.agent === id.agent && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length;
    return pidEquals(atomOrTextIdAt(r, 0), id);
  });
  if (idx === -1) throw new Error(`replaceRun: no run found with id ${id.agent}:${id.counter}`);
  const oldRun = runs[idx]!;
  if (oldRun.kind === "text") {
    throw new Error(`replaceRun: only single-position runs (marker/island/inline-object) are supported; got a text run at ${id.agent}:${id.counter}`);
  }
  if (newRun.kind === "text" || runLength(newRun) !== 1) {
    throw new Error(`replaceRun: newRun must be a single-position atom (marker/island/inline-object), not text or multi-position (got ${newRun.kind}, len ${runLength(newRun)})`);
  }
  if (!pidEquals(atomOrTextIdAt(newRun, 0), id)) {
    throw new Error(`replaceRun: newRun's id must equal the replaced run's id (${id.agent}:${id.counter})`);
  }

  const newRuns = runs.slice();
  newRuns[idx] = newRun;
  const frozenRuns = Object.freeze(newRuns);
  const newLeaf: Leaf = Object.freeze({ kind: "leaf", id: leaf.id, version: leaf.version + 1, runs: frozenRuns, summary: foldRuns(newRuns) });
  const replacements = new Map<ChunkId, readonly Leaf[]>([[leaf.id, [newLeaf]]]);

  const loOffset = leafFullStart[leafIndex.get(leaf.id)!]!;
  const hiOffset = loOffset + leaf.summary.fullLen; // newRun occupies the same 1 full position — leaf width is unchanged
  const newRootNodes = rebuildAndSplit(root, 0, loOffset, hiOffset, replacements);
  const newRoot: Node = newRootNodes.length === 1
    ? newRootNodes[0]!
    : Object.freeze({ kind: "internal", children: Object.freeze(newRootNodes), summary: foldNodes(newRootNodes) } satisfies Internal); // never actually splits (no atom-count change), but stay consistent with the other path-copy call sites
  const newLeaves = [...iterLeaves(newRoot)];
  // changedChunks: the single path-copied leaf holding `id` (version-bumped). Note this is
  // the CHUNK (leaf) id — `newLeaf.id` — NOT the position id `id`; the brief's inline `[id]`
  // sketch conflates the two, but changedChunks is typed `ChunkId[]` and the projector keys
  // its cache by chunk id, so the leaf id is the correct (and only type-correct) value.
  return { built: { root: newRoot, leaves: newLeaves, ...indexLeavesIncremental(idIndex, [newLeaf], newLeaves), nextCounter }, changed: [newLeaf.id] };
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
const makeStore = (built: Built, epoch: number, changed: readonly ChunkId[], prevLineage: symbol | undefined): RunStore => {
  const { root, leaves, idIndex, leafIndex, leafStart, nextCounter } = built;
  const lineage = Symbol("store"); // process-unique identity for THIS store version
  const store: RunStore = {
    liveLength: () => root.summary.liveLen,
    fullLength: () => root.summary.fullLen,
    chunks: function* () {
      for (const leaf of leaves) yield { id: leaf.id, version: leaf.version, runs: leaf.runs, liveLength: leaf.summary.liveLen } satisfies Chunk;
    },
    chunk: (id) => {
      const idx = leafIndex.get(id);
      if (idx === undefined) return undefined;
      const leaf = leaves[idx]!;
      return { id: leaf.id, version: leaf.version, runs: leaf.runs, liveLength: leaf.summary.liveLen };
    },
    runs: function* () {
      for (const leaf of leaves) yield* leafRuns(leaf);
    },
    // Bounded counterpart to `runs()`: O(log n) to the run holding `id` via the id index +
    // leafIndex bridge, then a forward scan from there. `runContains` (above) already carries
    // the "does this run hold this id" arithmetic (text agent+counter range vs atom equality),
    // so it's reused here rather than a second `runHolds` duplicating it.
    runsFrom: function* (id) {
      const leaf = idIndex.get(idKey(id));
      if (leaf === undefined) return;
      const from = leafIndex.get(leaf.id);
      if (from === undefined) return;
      let started = false;
      for (let i = from; i < leaves.length; i++) {
        runsFromLeafVisits++;
        for (const r of leafRuns(leaves[i]!)) {
          if (!started) {
            if (!runContains(r, id).found) continue; // skip earlier runs inside the arrival leaf
            started = true;
          }
          yield r;
        }
      }
    },
    liveIslands: () => liveIslands(root),
    positionIdAt: (o) => positionIdAt(root, o),
    offsetOf: (id) => offsetOf(idIndex, leafIndex, leafStart, id),
    isDeleted: (id) => isDeleted(idIndex, id),
    blockAt: (o) => blockAt(root, o),
    epoch: () => epoch,
    lineage,
    prevLineage,
    changedChunks: () => changed,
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
      const flat = [...iterLeaves(root)].flatMap((leaf) => [...leafRuns(leaf)]);
      const newRuns = spliceRuns(flat, deleteIds, reviveIds, livenessId, after, content);
      const newBuilt = buildTree(newRuns, leaves, nextCounter);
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
      const changed = newBuilt.leaves.filter((l) => prevVersions.get(l.id) !== l.version).map((l) => l.id);
      return makeStore(newBuilt, epoch + 1, changed, lineage);
    },
    replaceRun: (id, newRun) => {
      const { built: b, changed: c } = replaceRunInTree(built, id, newRun);
      return makeStore(b, epoch + 1, c, lineage);
    },
  };
  return Object.freeze(store);
};

// A SumTree-backed RunStore over `runs`. Same shape as `arrayStore` — a drop-in
// backend (rider 3); validated bit-identical against arrayStore by the differential
// harness. Base store: epoch 0, no changed chunks (nothing preceded it).
export const sumTree = (runs: readonly Run[]): RunStore => makeStore(buildTree(runs, undefined, 0), 0, [], undefined);
