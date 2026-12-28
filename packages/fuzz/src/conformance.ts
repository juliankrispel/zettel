// The differential harness: build the SAME doc + op sequence against TWO RunStore
// backends and assert bit-identical observable behavior after every op. ArrayStore
// is the permanent oracle — every future backend (SumTree, WASM/CRDT, ...) is
// validated bit-for-bit against it here. See
// packages/fuzz/src/regressions/README.md for the write-up; ArrayStore is never deleted.
import {
  arrayStore, createDoc, markStore, pid, text, materialize, positionCount, positionIdAt, offsetOf, applyOp, spliceAt, revive,
  type Doc, type IslandRun, type MarkStoreFactory, type Op, type PositionId, type Run, type RunStore,
} from "@zettel/model";
import { debugCheckTree } from "@zettel/model/testing";
import { project } from "@zettel/test-islands/bound";

// A backend constructor: same shape as `arrayStore` (and the future `sumTree`).
export type StoreFactory = (runs: readonly Run[]) => RunStore;

// The `makeDoc` seam: build a Doc whose `.store` and `.marks` come from arbitrary factories.
export const makeDoc = (runs: readonly Run[], storeFactory: StoreFactory, marksFactory: MarkStoreFactory = markStore): Doc =>
  createDoc(storeFactory(runs), [], marksFactory);

// An abstract, backend-independent description of one splice: interpreted against
// whatever doc state exists at that point in the sequence (offsets are clamped to
// the CURRENT live length, so the same spec is meaningful however long the doc has
// grown or shrunk by the time it's reached).
// `reviveCount` (optional, Task 6): when > 0 the spec is interpreted as a REVIVE of up
// to that many currently-tombstoned ids (sampled from the plan doc) instead of a splice
// — so the differential exercises the non-monotone liveness register (delete → revive →
// live), not only monotone deletes. Absent/0 ⇒ ordinary splice.
export interface SpliceSpec { readonly at: number; readonly del: number; readonly insText: string; readonly reviveCount?: number }

// Attrs/keys are unordered (see properties.ts) so compare with a key-sorted stringify
// rather than plain JSON.stringify.
export const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const keys = Object.keys(v as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

const idKey = (p: PositionId): string => `${p.peer}:${p.counter}`;

// One position's identity + content + liveness, atom-granular (a text run's i-th char is its own
// atom). Comparing at THIS grain sidesteps Run-OBJECT grouping entirely, which is a
// free implementation detail (sumTree's LEAF_TARGET chunking vs arrayStore's uncapped recompress
// — proven genuinely different, not just theoretically, by trying a Run-object-level comparison
// first: it fails on a >64-char merged run arrayStore keeps whole and sumTree fragments across
// leaves). runsFrom's contract only promises document order + inclusion of the id-holding run
// (which may carry LEADING atoms before `id` — the interior-text-run case) + tombstones; it makes
// no promise about where exactly that leading edge falls, since that's a property of each
// backend's own history-dependent Run grouping, not of the id or the content.
interface Atom { readonly id: PositionId; readonly fp: string }
const sameId = (a: PositionId, b: PositionId): boolean => a.peer === b.peer && a.counter === b.counter;
const flattenAtoms = (runs: readonly Run[]): Atom[] => {
  const out: Atom[] = [];
  for (const r of runs) {
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) {
        const id = pid(r.startId.peer, r.startId.counter + i);
        out.push({ id, fp: `text:${idKey(id)}:${r.text[i]}:${r.deleted ?? false}` });
      }
    } else {
      out.push({ id: r.id, fp: `${r.kind}:${idKey(r.id)}:${r.deleted ?? false}` });
    }
  }
  return out;
};

// Self-check: runsFrom(id), flattened to atoms and trimmed to start exactly at `id` (dropping any
// leading atoms the interior-run case may have handed back), must equal the FULL doc's own atom
// stream (this store's `runs()`, FULL space, tombstones included) from `id` to the end — no
// skipped atom, no early stop, right order, right liveness. An `id` absent from the store
// entirely must yield a genuinely empty iterable (not just "empty after trimming") — checked
// explicitly.
//
// NOTE (corrected — an earlier version of this comment claimed the Step 8 mutation, yielding
// from leaf 0 instead of the target leaf, is caught here; it is NOT. That mutation is
// output-identical: the generator's own `started` skip-guard discards every run before the true
// arrival leaf regardless of which leaf the scan starts at, so the flattened+trimmed atom stream
// this check compares is byte-identical whether the mutation is present or not. Measured: 21/21
// green under that mutation. See sumtree.ts's `debugRunsFromLeafVisits` and
// packages/model/src/runs-from.test.ts's boundedness test for the check that DOES catch it — a
// counted arrival cost, not content equality. This self-check earns its place on a DIFFERENT
// axis: it catches skipped/duplicated/missing atoms and wrong liveness in a single backend's
// runsFrom, independent of what its peer backend does — see `checkRunsFromAgree` below for the
// cross-backend agreement check.)
//
// `allAtoms`/`idxOf` are the store's full flattened run list — computed ONCE per store per
// checkStep call (below), not re-flattened per id, since `runs()` doesn't change within a step
// and seenIds grows to cover every id the corpus has ever minted.
const checkRunsFromSelfConsistent = (
  store: RunStore,
  allAtoms: readonly Atom[],
  idxOf: ReadonlyMap<string, number>,
  id: PositionId,
  label: string,
  key: string,
  step: number,
): void => {
  const idx = idxOf.get(idKey(id));
  const fromAtoms = flattenAtoms([...store.runsFrom(id)]);
  if (idx === undefined) {
    if (fromAtoms.length > 0) diff(`runsFrom(${label},${key}) unknown-id-not-empty`, step, fromAtoms.map((a) => a.fp), []);
    return;
  }
  const expected = allAtoms.slice(idx).map((a) => a.fp).join("|");
  const fromIdx = fromAtoms.findIndex((a) => sameId(a.id, id));
  const actual = fromIdx === -1 ? "<id missing from runsFrom output>" : fromAtoms.slice(fromIdx).map((a) => a.fp).join("|");
  if (actual !== expected) diff(`runsFrom(${label},${key})`, step, actual, expected);
};

// Trim a flattened atom list to start exactly at `id` (drop any leading atoms an interior-run
// lead-in handed back) — [] if `id` isn't present at all.
const trimAtId = (atoms: readonly Atom[], id: PositionId): readonly Atom[] => {
  const idx = atoms.findIndex((a) => sameId(a.id, id));
  return idx === -1 ? [] : atoms.slice(idx);
};

// Cross-backend agreement — the check the brief actually asked for ("the two backends are
// proven to agree on it under generated edits"). Abandoning a literal Run-object comparison (see
// the discrepancy write-up in the task report: Run-object grouping is a free
// per-backend implementation detail, and `runsFrom` is the first read to expose it) does NOT
// mean giving up cross-backend agreement — it means comparing at the grain the contract actually
// promises. Flatten each backend's own `runsFrom(id)` to atoms and trim BOTH to start exactly at
// `id` (the same trim rule `checkRunsFromSelfConsistent` uses for its own output), which
// discards exactly the leading-edge divergence that is permitted and compares everything the
// contract pins: order, content, and liveness from `id` to the end of the document.
const checkRunsFromAgree = (docA: Doc, docB: Doc, id: PositionId, key: string, step: number): void => {
  const aAtoms = trimAtId(flattenAtoms([...docA.store.runsFrom(id)]), id);
  const bAtoms = trimAtId(flattenAtoms([...docB.store.runsFrom(id)]), id);
  const aKey = aAtoms.map((a) => a.fp).join("|");
  const bKey = bAtoms.map((a) => a.fp).join("|");
  if (aKey !== bKey) diff(`runsFrom-agree(${key})`, step, aKey, bKey);
};

// Every id ever present in a run list (FULL space: text expands to one id per char,
// atoms contribute their own id) — used to seed/grow the "ids ever seen" set so
// offsetOf gets checked for both live AND tombstoned ids.
const idsOf = (runs: readonly Run[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of runs) {
    if (r.kind === "text") for (let i = 0; i < r.text.length; i++) out.push(pid(r.startId.peer, r.startId.counter + i));
    else out.push(r.id);
  }
  return out;
};

// Turn an abstract spec into a concrete Op against `planDoc` (an independent
// ArrayStore-backed doc advanced in lockstep, never one of the two docs under
// test) — this way op generation itself never depends on the backend being
// validated, so the SAME concrete op (same deleteIds/insert-after id/content) is
// guaranteed to hit both docA and docB even if one of them is broken from op 1.
// Every id ever tombstoned in a doc's FULL space — the revive candidate pool.
const deadIdsOf = (doc: Doc): PositionId[] =>
  idsOf([...doc.store.runs()].filter((r) => r.deleted === true));

export const specToOp = (planDoc: Doc, spec: SpliceSpec, opIndex: number, idSpacing = 1_000): Op => {
  // Revive branch: resurrect up to `reviveCount` currently-tombstoned ids. The
  // livenessId uses peer "rev…" which sorts AFTER "del…"/"ins…"/"base" under
  // pidCompare (peer-first), so a revive always outranks the delete that killed the
  // span and genuinely flips it back live — a real non-monotone liveness transition.
  if (spec.reviveCount && spec.reviveCount > 0) {
    const dead = deadIdsOf(planDoc);
    if (dead.length > 0) {
      const ids = dead.slice(0, spec.reviveCount);
      return revive(planDoc, ids, pid(`rev${opIndex}`, 0));
    }
    // nothing to revive → fall through to a harmless no-op splice (del 0, no insert)
  }
  const n = positionCount(planDoc);
  const offset = n === 0 ? 0 : ((spec.at % (n + 1)) + (n + 1)) % (n + 1);
  const del = Math.max(0, Math.min(spec.del, n - offset));
  // Insert ids are spaced `idSpacing` apart (1,000 unless asked) so each op outranks the last; an
  // insert must stay under that many characters.
  const content = spec.insText.length ? [text(pid(`ins${opIndex}`, 1_000_000 + opIndex * idSpacing), spec.insText)] : undefined;
  // livenessId for the delete: peer "del<opIndex>" (unique per step), so concurrent/
  // repeated deletes are distinguishable and every delete outranks a fresh insert (−∞).
  return spliceAt(planDoc, offset, del, content, undefined, undefined, pid(`del${opIndex}`, 0));
};

const insertedRuns = (op: Op): readonly Run[] => (op.op === "splice" && op.insert ? op.insert.content : []);

const diff = (label: string, step: number, a: unknown, b: unknown): never => {
  throw new Error(
    `differential harness: ${label} mismatch at step ${step}\n  A=${JSON.stringify(a)}\n  B=${JSON.stringify(b)}`,
  );
};

// After each op: materialize, positionCount, offsetOf (every id ever seen, live or
// tombstoned), and the projected tree must all agree bit-for-bit between docA/docB.
const checkStep = (docA: Doc, docB: Doc, seenIds: ReadonlyMap<string, PositionId>, step: number): void => {
  // A sumTree's own invariants first (order keys, summaries, the id index); other backends skip it.
  debugCheckTree(docA.store);
  debugCheckTree(docB.store);

  const mA = materialize(docA), mB = materialize(docB);
  if (mA !== mB) diff("materialize", step, mA, mB);

  const cA = positionCount(docA), cB = positionCount(docB);
  if (cA !== cB) diff("positionCount", step, cA, cB);

  const atomsA = flattenAtoms([...docA.store.runs()]);
  const idxOfA = new Map<string, number>();
  atomsA.forEach((a, i) => idxOfA.set(idKey(a.id), i));
  const atomsB = flattenAtoms([...docB.store.runs()]);
  const idxOfB = new Map<string, number>();
  atomsB.forEach((a, i) => idxOfB.set(idKey(a.id), i));

  for (const [key, id] of seenIds) {
    const oA = offsetOf(docA, id), oB = offsetOf(docB, id);
    if (oA !== oB) diff(`offsetOf(${key})`, step, oA, oB);

    checkRunsFromSelfConsistent(docA.store, atomsA, idxOfA, id, "A", key, step);
    checkRunsFromSelfConsistent(docB.store, atomsB, idxOfB, id, "B", key, step);
    checkRunsFromAgree(docA, docB, id, key, step);
  }

  // Cover the summary-guided reads too (positionIdAt / blockAt) — otherwise a backend's
  // O(log n) descent is never exercised by the differential gate.
  const pidKey = (p: PositionId | null) => (p === null ? "∅" : `${p.peer}:${p.counter}`);
  for (let o = 0; o < cA; o++) {
    const a = pidKey(positionIdAt(docA, o)), b = pidKey(positionIdAt(docB, o));
    if (a !== b) diff(`positionIdAt(${o})`, step, a, b);
    const ba = pidKey(docA.store.blockAt(o)), bb = pidKey(docB.store.blockAt(o));
    if (ba !== bb) diff(`blockAt(${o})`, step, ba, bb);
  }

  const pA = stableStringify(project(docA)), pB = stableStringify(project(docB));
  if (pA !== pB) diff("project", step, pA, pB);

  // The output-sensitive store query is still a backend contract. Keep the exact unbounded
  // read it replaces as the oracle until that door dies: each backend's bounded query must
  // agree with its own runs()-and-filter answer, then ArrayStore's linear implementation and
  // SumTree's summary-guided implementation must agree with each other.
  const islandsOf = (doc: Doc): string => stableStringify(
    [...doc.store.liveIslands()].map((run) => ({ id: run.id, islandType: run.islandType })),
  );
  const islandOracleOf = (doc: Doc): string => stableStringify(
    [...doc.store.runs()]
      .filter((run): run is IslandRun => run.kind === "island" && run.deleted !== true)
      .map((run) => ({ id: run.id, islandType: run.islandType })),
  );
  const islandsA = islandsOf(docA), islandsB = islandsOf(docB);
  const islandOracleA = islandOracleOf(docA), islandOracleB = islandOracleOf(docB);
  if (islandsA !== islandOracleA) diff("liveIslands(ArrayStore)-runs-oracle", step, islandsA, islandOracleA);
  if (islandsB !== islandOracleB) diff("liveIslands(SumTree)-runs-oracle", step, islandsB, islandOracleB);
  if (islandsA !== islandsB) diff("liveIslands", step, islandsA, islandsB);

  // Corpus-wide id-uniqueness (Task 6, pin d): no PositionId — live OR tombstoned —
  // may occur twice on either backend. With revive in the op mix this is the gate that
  // would catch an insert re-minting a tombstoned id (the original delete→undo bug).
  assertIdUnique(docA, step, "A");
  assertIdUnique(docB, step, "B");
};

const assertIdUnique = (doc: Doc, step: number, label: string): void => {
  const seen = new Map<string, number>();
  for (const r of doc.store.runs())
    for (const id of idsOf([r])) {
      const k = idKey(id);
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
  if (dupes.length) throw new Error(`differential harness: id-uniqueness violated on ${label} at step ${step}: ${dupes.join(", ")}`);
};

// The differential checker: build a Doc on storeA and a Doc on storeB from the SAME
// base run-list, apply the SAME sequence of splices (planned against an independent
// ArrayStore oracle so op shape never depends on either backend under test), and
// assert bit-identical observables after EVERY op. Throws with a labeled diff on the
// first divergence — this is the permanent conformance gate for any RunStore backend.
// With `retained`, every step's pair of docs is kept and, once the whole sequence has run, checked
// again exactly as at its own step: an old store must read the same after its successors exist.
// `idSpacing` is specToOp's, for inserts of 1,000 characters or more.
export const differential = (
  storeA: StoreFactory,
  storeB: StoreFactory,
  base: readonly Run[],
  specs: readonly SpliceSpec[],
  { retained = false, idSpacing }: { retained?: boolean; idSpacing?: number } = {},
): void => {
  let planDoc = makeDoc(base, arrayStore);
  let docA = makeDoc(base, storeA);
  let docB = makeDoc(base, storeB);

  const seenIds = new Map<string, PositionId>();
  for (const id of idsOf(base)) seenIds.set(idKey(id), id);

  checkStep(docA, docB, seenIds, 0);
  const kept: { docA: Doc; docB: Doc; seenIds: ReadonlyMap<string, PositionId>; step: number }[] = [];
  if (retained) kept.push({ docA, docB, seenIds: new Map(seenIds), step: 0 });

  specs.forEach((spec, i) => {
    const op = specToOp(planDoc, spec, i, idSpacing);
    planDoc = applyOp(planDoc, op);
    docA = applyOp(docA, op);
    docB = applyOp(docB, op);
    for (const id of idsOf(insertedRuns(op))) seenIds.set(idKey(id), id);
    checkStep(docA, docB, seenIds, i + 1);
    if (retained) kept.push({ docA, docB, seenIds: new Map(seenIds), step: i + 1 });
  });

  for (const k of kept) checkStep(k.docA, k.docB, k.seenIds, k.step);
};
