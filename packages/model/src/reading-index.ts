// THE MARKER INDEX: for every marker the document has ever held, the live claims on its
// `blockType` and `parent`, plus the marker RUN's own facts to fall back on. From those two,
// `effectiveOf` answers the question keypress-reachable layers actually ask -- "what type is this
// block, and whose child is it" -- in O(1), where today it costs a walk of every mark op with two
// anchor resolutions each.
//
// ── STATE HOLDS CLAIM SETS, NOT WINNERS ───────────────────────────────────────────────────────
//
// A mark is retired by NAMING its op id, so retiring the CURRENT WINNER must promote the
// runner-up. A winner-only state cannot do that: it threw the runner-up away at the moment it
// decided. The sets are bounded by the claims standing on ONE marker -- never by the document -- so
// this costs nothing a winner-only state was saving. `retire-promotes-runner-up` in
// `packages/fuzz/src/op-corpus.ts` exists to make that structural decision FALSIFIABLE rather than
// merely argued, and the mutation that keeps only the winner reddens on it.
//
// ── `foldTxn` IS A FUTURE `derive()` INSTANCE ─────────────────────────────────────────────────
//
// It takes `(state, txn)` and NOTHING ELSE. No doc, no store, no closure over either. When the
// fold primitive is eventually extracted -- at the point where this index and the attribution
// envelope index both exist -- that extraction must be a unification of things that already share
// a signature, not a migration. Do not give this function a doc, a store, or a closure; a
// (state, txn) => state that secretly reads a doc is a fold in name only.
//
// ── WHAT THE FOLD ASSUMES, STATED RATHER THAN LEFT IMPLICIT ───────────────────────────────────
//
// CAUSAL DELIVERY, which is the assumption `ops.ts` already makes and does not merely tolerate: a
// splice whose insert `after` cannot resolve has its content silently DROPPED there
// (`spliceRuns`), so a transaction that arrives before the one it depends on is already outside
// the model's contract. Concretely, a `blockType` claim folded before the splice that mints its
// marker indexes an entry whose `run` is null, and it stays null until that splice arrives -- at
// which point the claim is already there and attaches for free. RETIREMENT, by contrast, is
// order-free and is made so explicitly: `IndexState.retired` is the same grow-only set
// `marks.ts:retiredSet` builds, carried in state precisely so a retirement that arrives BEFORE the
// claim it names still suppresses it. That is not decoration -- the convergence claim is
// exactly this, and a fold that only removed from the claim arrays would be order-DEPENDENT.
import { serializePositionId, stampCompare, type PositionId, type Stamp } from "./ids.js";
import { emptyIdMap, idMapEntries, type IdMap } from "./id-hamt.js";
import { txnStamp } from "./txn-stamp.js";
import type { Doc } from "./doc.js";
import type { Transaction } from "./transaction.js";
import type { Op, Splice } from "./ops.js";
import { outOfOrder } from "./insert-order.js";
import { isLiveClaim, retiredSet, type MarkOp, type MarkOpId } from "./marks.js";

// `MarkOpId` is a `Stamp` (marks.ts), which is why `stampCompare` orders claims -- the same
// order `attributesAt` resolves marks by, so the index and the mark reader cannot disagree.
export interface Claim {
  readonly opId: MarkOpId;
  /**
   * The claimed value. `undefined` for a KEY-FORM remove (`removeMark`, no `target`), which is a
   * competitor within its type rather than a retirement -- exactly how `attributesAt` treats it:
   * it can outrank an add and suppress the attribute, at which point the fallback below stands.
   */
  readonly value: unknown;
}

/** The marker RUN's own facts -- the fallback under mark space, and the liveness this fold tracks. */
export interface MarkerRunFacts {
  readonly type: string;
  readonly parent: PositionId | "root";
  readonly deleted: boolean;
  /**
   * The LWW register identity for this marker's liveness (`runs.ts`). Carried so the fold can
   * apply the SAME rule `spliceRuns` applies -- a delete or revive wins only when it strictly
   * outranks the atom's current identity -- rather than believing every delete it is handed.
   * A stamp: the clock rides along, because it is compared first.
   */
  readonly livenessId: Stamp | undefined;
}

export interface MarkerEntry {
  /** Live claims, in mark-log order; the winner is the max by `stampCompare`. */
  readonly blockType: readonly Claim[];
  readonly parent: readonly Claim[];
  /** `null` when this key names no marker run in the doc -- see the causal-delivery note above. */
  readonly run: MarkerRunFacts | null;
}

export interface IndexState {
  readonly byMarker: ReadonlyMap<string, MarkerEntry>;
  /** Serialized EFFECTIVE parent id -> live child count. One lookup is `hasChildren`. */
  readonly children: ReadonlyMap<string, number>;
  /** The grow-only retired set, carried so retirement stays order-free. */
  readonly retired: ReadonlySet<string>;
  /** Serialized claim op id -> the key of the marker the claim stands on, for every live claim:
   *  how a retirement finds the one entry it changes. */
  readonly claims: ReadonlyMap<string, string>;
}

// ── PERSISTENT MAPS ───────────────────────────────────────────────────────────────────────────
//
// A fold copies nothing: each field is a persistent map (`IdMap`, a hash trie) that shares every
// entry a transaction does not write, so a state kept for an older document is never disturbed
// and a new one costs what its transaction touches. A key leaves by holding `undefined`, which no
// reader sees. Iteration is in hash order, which depends only on the keys held, so two states
// with the same entries iterate alike -- and compare equal -- however they were built. The trie
// sits in a private field: nothing reaches it but these methods.
class Persisted<V> implements ReadonlyMap<string, V> {
  readonly #map: IdMap<V | undefined>;
  readonly #size: number;
  constructor(map: IdMap<V | undefined>, size: number) { this.#map = map; this.#size = size; }
  static of<V>(entries: Iterable<readonly [string, V]>): Persisted<V> {
    let size = 0;
    const map = emptyIdMap<V | undefined>().setAll([...entries].map(([k, v]) => { size++; foldEntryVisits++; return [k, v] as const; }));
    return new Persisted(map, size);
  }
  get size(): number { return this.#size; }
  get(key: string): V | undefined { return this.#map.get(key); }
  has(key: string): boolean { return this.#map.get(key) !== undefined; }
  /** This map with `key` holding `value`, or without `key` when `value` is undefined. */
  with(key: string, value: V | undefined): Persisted<V> {
    const had = this.has(key);
    const map = this.#map.set(key, value);
    return map === this.#map ? this : new Persisted(map, this.#size + (value === undefined ? 0 : 1) - (had ? 1 : 0));
  }
  *entries(): MapIterator<[string, V]> {
    for (const [k, v] of idMapEntries(this.#map)) { foldEntryVisits++; if (v !== undefined) yield [k, v]; }
  }
  *keys(): MapIterator<string> { for (const [k] of this.entries()) yield k; }
  *values(): MapIterator<V> { for (const [, v] of this.entries()) yield v; }
  forEach(f: (value: V, key: string, map: ReadonlyMap<string, V>) => void): void { for (const [k, v] of this.entries()) f(v, k, this); }
  [Symbol.iterator](): MapIterator<[string, V]> { return this.entries(); }
  /** Its entries: how a test failure (and `JSON.stringify`) prints it. */
  toJSON(): [string, V][] { return [...this.entries()]; }
}
// The retired set: a `Persisted` map whose values are all `true`.
class PersistedSet implements ReadonlySet<string> {
  readonly #map: Persisted<true>;
  constructor(map: Persisted<true>) { this.#map = map; }
  get size(): number { return this.#map.size; }
  has(key: string): boolean { return this.#map.has(key); }
  with(key: string): PersistedSet { const map = this.#map.with(key, true); return map === this.#map ? this : new PersistedSet(map); }
  *keys(): SetIterator<string> { yield* this.#map.keys(); }
  values(): SetIterator<string> { return this.keys(); }
  *entries(): SetIterator<[string, string]> { for (const k of this.#map.keys()) yield [k, k]; }
  forEach(f: (value: string, key: string, set: ReadonlySet<string>) => void): void { for (const k of this.#map.keys()) f(k, k, this); }
  [Symbol.iterator](): SetIterator<string> { return this.keys(); }
  toJSON(): string[] { return [...this.keys()]; }
}
// A state's maps as persistent ones: those `foldTxn` and `recomputeIndex` made already are; any
// other is copied once.
const persisted = <V>(m: ReadonlyMap<string, V>): Persisted<V> => (m instanceof Persisted ? m : Persisted.of(m));
const persistedSet = (s: ReadonlySet<string>): PersistedSet =>
  (s instanceof PersistedSet ? s : new PersistedSet(Persisted.of([...s].map((k) => [k, true] as const))));

const EMPTY_ENTRY: MarkerEntry = Object.freeze({ blockType: [], parent: [], run: null });

const winner = (claims: readonly Claim[]): Claim | undefined =>
  claims.reduce<Claim | undefined>(
    (best, c) => (best === undefined || stampCompare(c.opId, best.opId) > 0 ? c : best), undefined);

/**
 * The EFFECTIVE block type and parent of one marker: mark space first, the marker run's own facts
 * underneath. `null` when the entry names no LIVE marker run -- a deleted marker has no block, and
 * a key that only ever held claims never had one.
 *
 * Confusing the two has caused a regression, and this distinction is why
 * `Reading.BlockSpan.structuralType` is named for the structural fact: `turnInto` is a mark op BY
 * DESIGN and never touches a marker's `markerType`, so after any block conversion the two
 * permanently disagree. Effective type is this function; structural type is that field.
 */
export const effectiveOf = (e: MarkerEntry): { type: string; parent: PositionId | "root" } | null => {
  if (e.run === null || e.run.deleted) return null;
  const t = winner(e.blockType);
  const p = winner(e.parent);
  return {
    type: typeof t?.value === "string" ? t.value : e.run.type,
    parent: p?.value === "root" ? "root"
      : p?.value !== null && typeof p?.value === "object" && "peer" in (p.value as object)
        ? p.value as PositionId
        : e.run.parent,
  };
};

// The claim's anchor, as a marker key. Sound because every `blockType`/`parent`
// claim anchors on an ID at both ends: every schema makes both types NON-EXPANDING, so
// `anchorAt` takes the `positionIdAt` branch at each end and both refs land on the marker itself.
// Attribution is therefore BY POSITION ID and never by resolved offset -- an offset would have to
// be recomputed against a doc, which is precisely the input `foldTxn` refuses.
const anchorMarkerKey = (op: MarkOp): string | null =>
  typeof op.start.ref === "object" ? serializePositionId(op.start.ref) : null;

const withClaim = (e: MarkerEntry, type: string, claim: Claim): MarkerEntry =>
  type === "blockType"
    ? { ...e, blockType: [...e.blockType, claim] }
    : { ...e, parent: [...e.parent, claim] };

// Test-only: the index entries a fold reads or writes, plus every entry any walk over a persistent
// map passes and every entry copied into a new one, read through `@zettel/model/testing`. A fold
// must cost what its transaction touches, not the document's marker count.
let foldEntryVisits = 0;
export const debugFoldEntryVisits = (): number => foldEntryVisits;
export const debugResetFoldEntryVisits = (): void => { foldEntryVisits = 0; };

// The key of the block `e` is a live child of, or null: none, a root, or no live block at all.
const parentKeyOf = (e: MarkerEntry | undefined): string | null => {
  const eff = e === undefined ? null : effectiveOf(e);
  return eff === null || eff.parent === "root" ? null : serializePositionId(eff.parent);
};

// The oracle's child counts, derived from every entry. The fold keeps them instead, as each
// entry it writes changes its parent (`put`, below); this derivation is what that is proven
// against, so it is the oracle's alone.
const childCounts = (byMarker: ReadonlyMap<string, MarkerEntry>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const e of byMarker.values()) {
    const k = parentKeyOf(e);
    if (k !== null) out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
};

// ── THE FROZEN ORACLE ─────────────────────────────────────────────────────────────────────────
//
// Written for OBVIOUSNESS and NEVER optimised. It is what the incremental fold is proven against,
// so a later reader who "improves" it destroys the gate rather than speeding anything up: the two
// implementations are only evidence while they are independent, and every trick moved from the
// fold into the oracle is one fewer bug the differential can see. If it is slow, that is the
// design. Nothing on a hot path calls it except a counted, reasoned recompute.
export const recomputeIndex = (doc: Doc): IndexState => {
  const byMarker = new Map<string, MarkerEntry>();
  for (const r of doc.store.runs()) {
    if (r.kind !== "marker") continue;
    byMarker.set(serializePositionId(r.id), {
      blockType: [], parent: [],
      run: {
        type: r.markerType,
        parent: r.parent ?? "root",
        deleted: r.deleted === true,
        livenessId: r.livenessId,
      },
    });
  }
  const retired = retiredSet(doc.markOps);
  const claims = new Map<string, string>();
  for (const op of doc.markOps) {
    if (op.type !== "blockType" && op.type !== "parent") continue;
    if (!isLiveClaim(op, retired)) continue; // retired by name, or a retirement itself
    const key = anchorMarkerKey(op);
    if (key === null) continue; // anchored on doc-start/doc-end: names no marker
    byMarker.set(key, withClaim(byMarker.get(key) ?? EMPTY_ENTRY, op.type, { opId: op.id, value: op.value }));
    claims.set(serializePositionId(op.id), key);
  }
  return {
    byMarker: Persisted.of(byMarker), children: Persisted.of(childCounts(byMarker)),
    retired: persistedSet(retired), claims: Persisted.of(claims),
  };
};

// ── THE INCREMENTAL UPDATE ────────────────────────────────────────────────────────────────────

// The state a fold is building: each field the persistent map the next write replaces.
interface Draft {
  byMarker: Persisted<MarkerEntry>;
  children: Persisted<number>;
  retired: PersistedSet;
  claims: Persisted<string>;
}
const entryOf = (d: Draft, key: string): MarkerEntry | undefined => {
  foldEntryVisits++;
  return d.byMarker.get(key);
};
// Writes `next` as `key`'s entry, and moves one child count when that changes the block it is a
// live child of: the counts stay what the oracle derives from every entry.
const put = (d: Draft, key: string, next: MarkerEntry): void => {
  foldEntryVisits++;
  const was = parentKeyOf(d.byMarker.get(key)), is = parentKeyOf(next);
  if (was !== is) {
    if (was !== null) { const n = d.children.get(was)! - 1; d.children = d.children.with(was, n === 0 ? undefined : n); }
    if (is !== null) d.children = d.children.with(is, (d.children.get(is) ?? 0) + 1);
  }
  d.byMarker = d.byMarker.with(key, next);
};

// The SAME rule `spliceRuns` (ops.ts) applies: liveness is a convergent LWW register, and a
// delete or revive takes a position only when its op identity STRICTLY outranks the identity
// currently stamped on it (an absent one is -infinity). Believing every delete instead would make
// the fold disagree with the store the oracle reads, which is the whole failure this mirrors away.
// Compared by `stampCompare` (clock, then name), exactly as `spliceRuns` compares.
const setLiveness = (d: Draft, id: PositionId, deleted: boolean, opLivenessId: Stamp | undefined): void => {
  const e = entryOf(d, serializePositionId(id));
  if (e === undefined || e.run === null) return; // a text atom, or a marker this index never saw
  const current = e.run.livenessId;
  if (current !== undefined && !(opLivenessId !== undefined && stampCompare(opLivenessId, current) > 0)) return;
  put(d, serializePositionId(id), { ...e, run: { ...e.run, deleted, livenessId: opLivenessId } });
};

// `clock` is the transaction's (`TxMeta.clock`): the fold sees only `(state, txn)`, so it stamps
// the op's livenessId itself, the same way `applyOp` does before the store sees it.
// `apply`'s refusals, mirrored from `(state, txn)` alone: a splice whose inserted ids do not ascend
// is refused whole; an insert naming a marker the doc has held (`already-applied`, a re-sent
// change) is refused while its deletes and revives still apply. The fold sees only markers, so an
// insert whose only held ids are text it cannot see -- possible only when a peer name is reused --
// is not mirrored.
const applySpliceOp = (d: Draft, s: Splice, clock: number | undefined): void => {
  const content = s.insert?.content ?? [];
  if (outOfOrder(content) !== undefined) return;
  const stamp = s.livenessId === undefined ? undefined : txnStamp(s.livenessId, clock);
  for (const id of s.deleteIds) setLiveness(d, id, true, stamp);
  for (const id of s.reviveIds ?? []) setLiveness(d, id, false, stamp);
  const held = content.some((r) => r.kind === "marker" && (entryOf(d, serializePositionId(r.id))?.run ?? null) !== null);
  if (held) return;
  for (const r of content) {
    if (r.kind !== "marker") continue;
    const key = serializePositionId(r.id);
    // Inserted atoms carry NO livenessId and are always live (`spliceRuns`: "creation is not a
    // liveness assertion"), so any later delete takes them regardless of its own id.
    put(d, key, {
      ...(entryOf(d, key) ?? EMPTY_ENTRY),
      run: { type: r.markerType, parent: r.parent ?? "root", deleted: false, livenessId: undefined },
    });
  }
};

const applyMarkOp = (d: Draft, m: MarkOp, clock: number | undefined): void => {
  if (m.action === "remove" && m.target !== undefined) {
    // Retirement BY NAME. Recording it in `retired` is what makes this order-free; dropping the
    // claim from the one entry it stands on (found through `claims`) is what promotes the
    // runner-up, and it promotes it for free precisely because the state kept the whole claim set
    // rather than a decision about it.
    const dead = serializePositionId(m.target);
    d.retired = d.retired.with(dead);
    const key = d.claims.get(dead);
    if (key === undefined) return; // no live claim by that name: a mark of another type, or not here yet
    d.claims = d.claims.with(dead, undefined);
    const e = entryOf(d, key)!;
    put(d, key, {
      ...e,
      blockType: e.blockType.filter((c) => serializePositionId(c.opId) !== dead),
      parent: e.parent.filter((c) => serializePositionId(c.opId) !== dead),
    });
    return;
  }
  if (m.type !== "blockType" && m.type !== "parent") return;
  if (d.retired.has(serializePositionId(m.id))) return; // named by a retirement that arrived first
  const key = anchorMarkerKey(m);
  if (key === null) return;
  // `apply` refuses a mark op whose id is in the mark log, whatever its clock (`already-applied`):
  // a live claim of that name is in `claims`, and a retired one in `retired`, above.
  const id = serializePositionId(m.id);
  if (d.claims.has(id)) return;
  put(d, key, withClaim(entryOf(d, key) ?? EMPTY_ENTRY, m.type, { opId: txnStamp(m.id, clock), value: m.value }));
  d.claims = d.claims.with(id, key);
};

const applyOne = (d: Draft, op: Op, clock: number | undefined): void => {
  // A PATH-SCOPED op edits a nested slot Doc, never this doc's runs or mark log (`applyOp`
  // recurses into the island and hands the outer doc back its OWN `markOps`). Indexing it here
  // would invent claims and markers the oracle -- which reads only `doc.store.runs()` and
  // `doc.markOps` -- can never see.
  if (op.path !== undefined && op.path.length > 0) return;
  if (op.op === "mark") { applyMarkOp(d, op.markOp, clock); return; }
  // `apply` skips an op of a kind this version does not know (`unknown-op`); so does the index.
  if (op.op === "splice") applySpliceOp(d, op, clock);
};

/**
 * THE PURE UPDATE. `(state, txn) => state`, and those two arguments are the whole input -- see the
 * `derive()` note in this file's header before adding a third. Nothing is copied: `state` keeps
 * every map it had, and the result shares every entry the transaction did not write.
 */
export const foldTxn = (state: IndexState, txn: Transaction): IndexState => {
  const d: Draft = {
    byMarker: persisted(state.byMarker), children: persisted(state.children),
    retired: persistedSet(state.retired), claims: persisted(state.claims),
  };
  for (const op of txn.ops) applyOne(d, op, txn.meta.clock);
  return { byMarker: d.byMarker, children: d.children, retired: d.retired, claims: d.claims };
};
