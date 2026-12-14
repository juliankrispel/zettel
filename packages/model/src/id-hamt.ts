// ─────────────────────────────────────────────────────────────────────────────
// id-hamt — a persistent (immutable, structurally-shared) hash array-mapped trie
// keyed by string, values V. Built for the sum-tree's secondary id index (`idIndex`,
// in place of a plain rebuilt-every-edit `Map`): `set`
// path-copies root→leaf, sharing every untouched subtree BY REFERENCE, so an old
// snapshot (any previously-observed `IdMap`) is provably unaffected by a later
// `set` — see the "immutability: a retained old version is never mutated by later
// edits" property in sumtree.ts's differential harness, which this module exists
// to keep passing once the sum-tree's own idIndex becomes persistent too.
//
// 32-way branching (matches the tree's FANOUT), 5-bit chunks of a 32-bit FNV-1a
// hash of the key. Internal nodes are BITMAP-indexed (a `bitmap: number` marking
// which of the 32 possible child slots are occupied + a dense `children` array
// holding only those slots, ordered by ascending chunk index) — standard HAMT,
// avoids allocating 32-wide sparse arrays. A leaf holds one key/value pair
// directly; a genuine hash collision (two distinct keys whose 32-bit FNV-1a hash
// happens to coincide) or chunk exhaustion (7 chunks of 5 bits = 35 >= 32 bits,
// so chunks 0..6 fully determine the hash — see `mergeTwoHashed` below) falls
// back to a COLLISION node: a small linear-scanned list of entries, sorted by key
// for a deterministic shape.
//
// No classes: nodes are frozen plain data, `IdMap<V>` itself is a frozen object
// of closures returned by the `makeIdMap` factory (mirrors sumtree.ts's
// `makeStore`).
// ─────────────────────────────────────────────────────────────────────────────

const BITS = 5; // 2^5 = 32-way branching, matches FANOUT
const MASK = 0x1f;
const MAX_DEPTH = 6; // chunks 0..6 (7 chunks * 5 bits = 35) cover all 32 hash bits

// ── FNV-1a 32-bit string hash ───────────────────────────────────────────────

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const fnv1a = (s: string): number => {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0; // unsigned 32-bit
};

// ── Nodes ────────────────────────────────────────────────────────────────────

interface LeafNode<V> {
  readonly kind: "leaf";
  readonly hash: number;
  readonly key: string;
  readonly value: V;
}
interface CollisionNode<V> {
  readonly kind: "collision";
  readonly hash: number;
  readonly entries: readonly (readonly [string, V])[]; // sorted by key
}
interface BranchNode<V> {
  readonly kind: "branch";
  readonly bitmap: number;
  readonly children: readonly HamtNode<V>[]; // dense, ordered by ascending chunk index
}
export type HamtNode<V> = LeafNode<V> | CollisionNode<V> | BranchNode<V>;

// Test-only: every trie node made, so a gate can count what a build allocates against the nodes
// the finished trie holds.
let nodeAllocCount = 0;
export const debugNodeAllocCount = (): number => nodeAllocCount;
export const debugResetNodeAllocCount = (): void => { nodeAllocCount = 0; };

const makeLeaf = <V>(hash: number, key: string, value: V): LeafNode<V> => {
  nodeAllocCount++;
  return Object.freeze({ kind: "leaf", hash, key, value });
};

const makeCollision = <V>(hash: number, entries: readonly (readonly [string, V])[]): CollisionNode<V> => {
  nodeAllocCount++;
  return Object.freeze({ kind: "collision", hash, entries: Object.freeze([...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) });
};

// The NODE is frozen; its `children` array deliberately is NOT. Freezing the array
// was, on measurement, essentially the entire cost of this module: re-setting 12,932
// entries (a whole-document edit on a large real document) took 34.6ms with it and 7.7ms
// without, and freezing the node object alone accounts for almost none of that. The
// array's immutability is carried by the `readonly HamtNode<V>[]` type (which rejects
// `children[i] = x` at compile time) and by the fact that no code outside this ~200-line
// module can reach a node at all -- `IdMap` exposes only get/set/setAll, and `debugRoot`
// is a test-only hatch. What `Object.freeze` was really guarding -- that a retained old
// version is never disturbed by a later edit -- is pinned directly, by property, in
// id-hamt.test.ts ("set is persistent", "structural sharing") and differential.test.ts
// ("immutability: a retained old version is never mutated by later edits").
const makeBranch = <V>(bitmap: number, children: readonly HamtNode<V>[]): BranchNode<V> => {
  nodeAllocCount++;
  return Object.freeze({ kind: "branch", bitmap, children });
};

const entriesOf = <V>(node: LeafNode<V> | CollisionNode<V>): (readonly [string, V])[] =>
  node.kind === "collision" ? [...node.entries] : [[node.key, node.value]];

// ── Bit twiddling ────────────────────────────────────────────────────────────

const chunkOf = (hash: number, depth: number): number => (hash >>> (depth * BITS)) & MASK;
const bitpos = (chunk: number): number => 1 << chunk;

const popcount = (x: number): number => {
  let n = x - ((x >> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >> 2) & 0x33333333);
  n = (n + (n >> 4)) & 0x0f0f0f0f;
  return (n * 0x01010101) >> 24;
};

// Index of `bit`'s slot within a bitmap-indexed dense children array.
const slotIndex = (bitmap: number, bit: number): number => popcount(bitmap & (bit - 1));

// ── Merge two hash-tagged nodes (leaf or collision) that landed in the same slot ──
//
// Used both for "two leaves collide at this depth" (set into an empty spot that
// turns out to already hold something) and, degenerately, for "push an existing
// leaf/collision down because the new key's hash diverges from it partway down an
// existing branch". Recurses on shared chunks; once `depth` exceeds MAX_DEPTH, all
// 32 bits have been consumed identically by both hashes, so — by the chunk-
// exhaustion argument above — the hashes must be BIT-IDENTICAL (a genuine
// collision), never an algorithmic dead end: combine entries into one collision
// node keyed by that shared hash.
const mergeTwoHashed = <V>(
  a: LeafNode<V> | CollisionNode<V>,
  b: LeafNode<V> | CollisionNode<V>,
  depth: number,
): HamtNode<V> => {
  if (depth > MAX_DEPTH) return makeCollision(a.hash, [...entriesOf(a), ...entriesOf(b)]);
  const ca = chunkOf(a.hash, depth);
  const cb = chunkOf(b.hash, depth);
  if (ca === cb) return makeBranch(bitpos(ca), [mergeTwoHashed(a, b, depth + 1)]);
  return ca < cb ? makeBranch(bitpos(ca) | bitpos(cb), [a, b]) : makeBranch(bitpos(ca) | bitpos(cb), [b, a]);
};

// ── get / set ────────────────────────────────────────────────────────────────

const nodeGet = <V>(node: HamtNode<V> | undefined, key: string, hash: number, depth: number): V | undefined => {
  if (!node) return undefined;
  if (node.kind === "leaf") return node.key === key ? node.value : undefined;
  if (node.kind === "collision") {
    if (node.hash !== hash) return undefined;
    for (const [k, v] of node.entries) if (k === key) return v;
    return undefined;
  }
  const bit = bitpos(chunkOf(hash, depth));
  if ((node.bitmap & bit) === 0) return undefined;
  return nodeGet(node.children[slotIndex(node.bitmap, bit)], key, hash, depth + 1);
};

// PATH-COPY: returns a NEW node, sharing every subtree not on the root→leaf path.
// Returns the SAME node reference when the write is a genuine no-op (same key,
// `Object.is`-equal value already present) so callers one level up can detect
// "nothing changed here" and share too.
const nodeSet = <V>(node: HamtNode<V> | undefined, key: string, value: V, hash: number, depth: number): HamtNode<V> => {
  if (!node) return makeLeaf(hash, key, value);

  if (node.kind === "leaf") {
    if (node.key === key) return Object.is(node.value, value) ? node : makeLeaf(hash, key, value);
    return mergeTwoHashed(node, makeLeaf(hash, key, value), depth);
  }

  if (node.kind === "collision") {
    if (node.hash !== hash) return mergeTwoHashed(node, makeLeaf(hash, key, value), depth);
    const idx = node.entries.findIndex(([k]) => k === key);
    if (idx !== -1 && Object.is(node.entries[idx]![1], value)) return node;
    const entries = idx === -1 ? [...node.entries, [key, value] as const] : node.entries.map((e, i) => (i === idx ? ([key, value] as const) : e));
    return makeCollision(hash, entries);
  }

  // branch
  const chunk = chunkOf(hash, depth);
  const bit = bitpos(chunk);
  const idx = slotIndex(node.bitmap, bit);
  if ((node.bitmap & bit) === 0) {
    const children = [...node.children.slice(0, idx), makeLeaf(hash, key, value), ...node.children.slice(idx)];
    return makeBranch(node.bitmap | bit, children);
  }
  const child = node.children[idx]!;
  const newChild = nodeSet(child, key, value, hash, depth + 1);
  if (newChild === child) return node; // untouched — share this whole subtree
  const children = node.children.slice();
  children[idx] = newChild;
  return makeBranch(node.bitmap, children);
};

// ── Public interface ────────────────────────────────────────────────────────

export interface IdMap<V> {
  get(key: string): V | undefined;
  set(key: string, v: V): IdMap<V>;
  // Fold many writes into ONE new IdMap. `set` allocates a fresh frozen wrapper (and
  // two closures) per call, which is pure waste when a caller is applying thousands of
  // writes and will only ever observe the last -- the sum-tree's index update after a
  // multi-leaf edit is exactly that shape. Returns the SAME map when nothing changed.
  setAll(entries: Iterable<readonly [string, V]>): IdMap<V>;
}

// Concrete shape returned by `makeIdMap`: adds a `root` field beyond the public
// `IdMap<V>` contract, used only by `debugRoot` below to let tests reach into a
// node for reference-equality (structural-sharing) proofs. Callers that only see
// the `IdMap<V>` type (the sum-tree's wiring) never observe it.
interface IdMapImpl<V> extends IdMap<V> {
  readonly root: HamtNode<V> | undefined;
}

// Test-only instrumentation: counts IdMap WRAPPER allocations, so a gate can assert a
// batched index update allocates one map for the whole edit rather than one per atom
// (i.e. that `setAll` is genuinely folding, not looping over `set`). Not part of any
// public contract; same standing as sumtree.ts's debugBuildTreeCount.
let idMapAllocCount = 0;
export const debugIdMapAllocCount = (): number => idMapAllocCount;
export const debugResetIdMapAllocCount = (): void => {
  idMapAllocCount = 0;
};

const makeIdMap = <V>(root: HamtNode<V> | undefined): IdMap<V> => {
  idMapAllocCount++;
  const impl: IdMapImpl<V> = Object.freeze({
    get: (key: string) => nodeGet(root, key, fnv1a(key), 0),
    set: (key: string, v: V) => makeIdMap(nodeSet(root, key, v, fnv1a(key), 0)),
    setAll: (entries: Iterable<readonly [string, V]>) => {
      let r = root;
      for (const [k, v] of entries) r = nodeSet(r, k, v, fnv1a(k), 0);
      return r === root ? impl : makeIdMap(r); // nothing moved — hand back the same map
    },
    root,
  });
  return impl;
};

export const emptyIdMap = <V>(): IdMap<V> => makeIdMap<V>(undefined);

// Every entry of `m`, in hash order: the order of the first 5-bit chunk where two hashes differ
// (collisions by key), so it depends only on the keys a map holds, never on the order they were
// set in. Not on `IdMap` itself: the sum-tree's index never iterates, and the reading index
// (reading-index.ts) reaches it through this function.
export function* idMapEntries<V>(m: IdMap<V>): Generator<readonly [string, V]> {
  const stack: HamtNode<V>[] = [];
  const root = (m as IdMapImpl<V>).root;
  if (root !== undefined) stack.push(root);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === "leaf") yield [node.key, node.value];
    else if (node.kind === "collision") yield* node.entries;
    else for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
}

// The trie `emptyIdMap().setAll(entries)` builds, with each node made once: the entries are
// bucketed by their hash chunk at each depth and each bucket built below its branch, where `setAll`
// copies the path to every key it places. One key written more than once (the last write wins)
// comes back from its bucket as a leaf, and stands in its branch's place: `setAll` never leaves a
// branch whose one child is a leaf.
export const idMapFromEntries = <V>(entries: Iterable<readonly [string, V]>): IdMap<V> => {
  const keys: string[] = [], values: V[] = [], hashes: number[] = [];
  for (const [k, v] of entries) { keys.push(k); values.push(v); hashes.push(fnv1a(k)); }
  const build = (at: readonly number[], depth: number): HamtNode<V> => {
    const first = at[0]!;
    if (at.length === 1) return makeLeaf(hashes[first]!, keys[first]!, values[first]!);
    if (depth > MAX_DEPTH) { // every hash here is the same (see `mergeTwoHashed`)
      const last = new Map<string, V>();
      for (const i of at) last.set(keys[i]!, values[i]!);
      if (last.size > 1) return makeCollision(hashes[first]!, [...last]);
      return makeLeaf(hashes[first]!, keys[first]!, last.get(keys[first]!)!);
    }
    const buckets: number[][] = [];
    for (const i of at) (buckets[chunkOf(hashes[i]!, depth)] ??= []).push(i);
    let bitmap = 0;
    const children: HamtNode<V>[] = [];
    buckets.forEach((bucket, chunk) => { bitmap |= bitpos(chunk); children.push(build(bucket, depth + 1)); });
    const only = children.length === 1 ? children[0]! : undefined;
    return only?.kind === "leaf" ? only : makeBranch(bitmap, children);
  };
  return makeIdMap(keys.length === 0 ? undefined : build(keys.map((_, i) => i), 0));
};

// Test-only escape hatch: reach an `IdMap`'s root node to assert reference
// equality on an untouched subtree after a `set` (the structural-sharing proof —
// see id-hamt.test.ts). Not part of the public `IdMap<V>` contract.
export const debugRoot = <V>(m: IdMap<V>): HamtNode<V> | undefined => (m as IdMapImpl<V>).root;

export { fnv1a as hashKeyForTest };
