import { pidEquals, rankCompare, stampCompare, stampEquals, withClock, type PositionId, type Stamp } from "./ids.js";
import { txnStamp } from "./txn-stamp.js";
import { positionIdAt, type Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import type { RunStore } from "./store.js";
import { runLength, type Run, type IslandRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import type { Path } from "./islands.js";
import type { Skip, SkipSink } from "./skip.js";
import { carryIndex } from "./index-carry.js";
import { idOfPositionInRun, outOfOrder } from "./insert-order.js";
import { findIsland } from "./resolve-island.js";
import { ownSlot } from "./own-slot.js";

export type InsertRef = PositionId | "doc-start";

/** A change to a document's positions: some deleted, some deleted ones brought back, and runs
 *  inserted after a position. A host reads one in a transaction; commands make them. */
export interface Splice {
  /** Tells it from a mark change. */
  readonly op: "splice";
  /** The positions it deletes. */
  readonly deleteIds: readonly PositionId[];
  /** The deleted positions it brings back. */
  readonly reviveIds?: readonly PositionId[];
  // REQUIRED iff `deleteIds` or `reviveIds` is non-empty — the op's LWW identity for the
  // liveness register it writes. Absent for pure inserts (creation asserts no liveness).
  /** The change's name, when it deletes or brings back positions; absent for an insert alone. */
  readonly livenessId?: PositionId;
  /** The runs it inserts, after a position or at the document's start. */
  readonly insert?: { readonly after: InsertRef; readonly content: readonly Run[] };
  /** The island slot it changes; the outer document when absent. */
  readonly path?: Path;
}
/** A change to a document's marks, or to a block's or island's attributes: one `MarkOp`. */
export interface MarkChange {
  /** Tells it from a splice. */
  readonly op: "mark";
  /** The mark change. */
  readonly markOp: MarkOp;
  /** The island slot it changes; the outer document when absent. */
  readonly path?: Path;
}
/** One change to a document: a splice of positions or a mark change. A host passes ops to
 *  `dispatch` or returns them in a command's edit; a kind from a newer version is skipped as
 *  `unknown-op`. */
export type Op = Splice | MarkChange;


// Expand runs to a flat position list, filter deletes, insert content after `after`, re-compress text.
// `clock` is the enclosing transaction's Lamport clock (`TxMeta.clock`); a splice stamps it onto
// its `livenessId` so the liveness register compares clock first, name second.
export const applyOp = (doc: Doc, op: Op, onSkip?: SkipSink, clock?: number): Doc => {
  const placed = op.op === "splice" && !op.path?.length ? placeSplice(doc, op, onSkip) : op;
  return placed === undefined ? doc : carryIndex(doc, applyOpUncached(doc, placed, onSkip, clock), placed);
};

const at = (id: PositionId): string => `${id.peer}@${id.counter}`;

// The splice as it will apply, or undefined when it is refused. Placement is resolved here,
// not in the store, so a sibling longer than one store leaf is stepped over whole, and
// `carryIndex` sees the anchor actually used.
const placeSplice = (doc: Doc, op: Splice, onSkip?: SkipSink): Splice | undefined => {
  const report = (code: Skip["code"], detail: string): void => onSkip?.({ code, detail });
  const content = op.insert?.content ?? [];
  const disorder = outOfOrder(content);
  if (disorder !== undefined) {
    report("insert-ids-not-ascending", `${at(disorder[0])} does not outrank ${at(disorder[1])}`);
    return undefined;
  }
  const firstRun = content.find((r) => runLength(r) > 0);
  const first = firstRun === undefined ? undefined : idOfPositionInRun(firstRun, 0);
  const targets = [...op.deleteIds, ...(op.reviveIds ?? [])];
  const absent = targets.filter((id) => doc.store.offsetOf(id) === null).length;
  if (absent > 0) report("target-absent", `${absent} of ${targets.length} delete/revive ids not in doc`);
  if (first === undefined) return absent > 0 && absent === targets.length && !op.insert ? undefined : op;
  const held = heldId(doc.store, op.insert!.content);
  if (held !== undefined) {
    report("already-applied", `insert of ${at(first)}…, and the doc already holds ${at(held)}`);
    const { insert: _, ...rest } = op;
    return targets.length > 0 ? rest : undefined;
  }
  const after = effectiveAfter(doc.store, op.insert!.after, first);
  if (after === undefined) {
    report("anchor-absent", `insert after ${at(op.insert!.after as PositionId)}, not in doc`);
    const { insert: _, ...rest } = op;
    return targets.length > 0 ? rest : undefined;
  }
  return after === op.insert!.after ? op : { ...op, insert: { ...op.insert!, after } };
};

// A position of `content` the store has ever held (a tombstone counts), if any. Every position
// counts, not only the first, so an insert only some of whose ids the doc holds is found too.
// Two ways to ask: per position (`offsetOf`, an index lookup on the sumtree but itself a walk on
// the array store that island slots use), or one walk of the store's runs against the insert's id
// ranges. The walk is taken only when the insert is a large share of the store, so its cost stays
// within a constant of the insert's size and never grows with a big document: a 2,000-character
// paste into a 2,000-run cell took ~40 ms asking per position, ~1 ms walking.
const WALK_SHARE = 8;
const heldId = (store: RunStore, content: readonly Run[]): PositionId | undefined => {
  const ranges = new Map<string, [number, number][]>(); // peer -> the insert's counter ranges
  let positions = 0;
  for (const r of content) {
    const n = runLength(r);
    if (n === 0) continue;
    const id = idOfPositionInRun(r, 0);
    const own = ranges.get(id.peer) ?? [];
    const last = own[own.length - 1];
    if (last !== undefined && last[1] + 1 === id.counter) last[1] += n; // runs split only by attrs
    else ranges.set(id.peer, [...own, [id.counter, id.counter + n - 1]]);
    positions += n;
  }
  if (positions * WALK_SHARE <= store.fullLength()) {
    for (const r of content)
      for (let i = 0; i < runLength(r); i++) {
        const id = idOfPositionInRun(r, i);
        if (store.offsetOf(id) !== null) return id;
      }
    return undefined;
  }
  for (const r of store.runs()) {
    const n = runLength(r);
    if (n === 0) continue;
    const { peer, counter } = idOfPositionInRun(r, 0);
    for (const [lo, hi] of ranges.get(peer) ?? [])
      if (lo <= counter + n - 1 && counter <= hi) return { peer, counter: Math.max(lo, counter) };
  }
  return undefined;
};

// Steps past the atoms after `after` that outrank `first`: concurrent siblings at this anchor,
// and their descendants, sort before the new content. Undefined when `after` is not in the store.
const effectiveAfter = (store: RunStore, after: InsertRef, first: PositionId): InsertRef | undefined => {
  let eff = after;
  let found = after === "doc-start";
  for (const r of after === "doc-start" ? store.runs() : store.runsFrom(after)) {
    let i = 0;
    if (!found) {
      found = true;
      i = r.kind === "text" ? (after as PositionId).counter - r.startId.counter + 1 : 1;
    }
    if (i >= runLength(r)) continue;
    // Ids ascend within a text run, so its first remaining atom ranks lowest.
    if (rankCompare(idOfPositionInRun(r, i), first) <= 0) return eff;
    eff = idOfPositionInRun(r, runLength(r) - 1);
  }
  return found ? eff : undefined;
};

const applyOpUncached = (doc: Doc, op: Op, onSkip?: SkipSink, clock?: number): Doc => {
  const skip = (code: Skip["code"], detail: string): Doc => {
    onSkip?.({ code, detail });
    return doc;
  };
  // Checked before the path, so an unknown kind is reported as one whether or not its path resolves.
  const kind: unknown = (op as { readonly op: unknown }).op;
  if (kind !== "splice" && kind !== "mark") return skip("unknown-op", String(kind));
  const path = op.path ?? [];
  if (path.length > 0) {
    const [step, ...rest] = path;
    const hit = findIsland(doc, step!.islandId);
    if (hit === undefined) return skip("island-absent", `path step names island ${step!.islandId.peer}@${step!.islandId.counter}, not in doc`);
    const isl = hit.island;
    const slot = ownSlot(isl, step!.slotId) ?? { store: arrayStore([]), markOps: [] };
    const newSlot = applyOp(slot, { ...op, path: rest }, onSkip, clock);
    if (newSlot === slot) return doc;
    const updatedIsland: IslandRun = { ...isl, slots: { ...isl.slots, [step!.slotId]: newSlot } };
    // replaceRun path-copies only the island's own chunk/leaf — the outer store
    // keeps its backend (sumTree stays sumTree) and every other chunk keeps id+version.
    // Do NOT rebuild via arrayStore(runs) — that flattens the whole store.
    return { store: doc.store.replaceRun(isl.id, updatedIsland), markOps: doc.markOps };
  }

  if (op.op === "mark") {
    // A mark op is one id, whatever clock stamps it. Looking for it is folded into the copy the
    // log needs anyway, so a mark change still walks the log once.
    const { peer, counter } = op.markOp.id;
    const n = doc.markOps.length;
    const markOps = new Array<MarkOp>(n + 1);
    for (let i = 0; i < n; i++) {
      const m = doc.markOps[i]!;
      if (m.id.counter === counter && m.id.peer === peer) return skip("already-applied", `mark ${at(op.markOp.id)} is in the doc's mark log`);
      markOps[i] = m;
    }
    markOps[n] = { ...op.markOp, id: txnStamp(op.markOp.id, clock) };
    return { ...doc, markOps };
  }

  // Mark deleted positions dead (retain as tombstones) instead of filtering them
  // out, then insert content — see spliceRuns for the full rationale.
  // The stamp travels in `applySplice`'s existing `livenessId` parameter, so every backend and
  // fast path carries the clock with no signature change of its own.
  const insert = op.insert;
  const stamp = op.livenessId === undefined ? undefined : txnStamp(op.livenessId, clock);
  return { store: doc.store.applySplice(op.deleteIds, op.reviveIds ?? [], stamp, insert?.after ?? "doc-start", insert?.content ?? []), markOps: doc.markOps };
};

// The (delete, revive) id sets one splice resolves against, keyed for O(1) lookup.
// Built ONCE per op by `livenessKeys` and then shared across every run-list that op
// touches -- see `spliceRunsWith` for why that sharing is load-bearing rather than
// a micro-optimisation.
export type LivenessKeys = { readonly del: ReadonlySet<string>; readonly rev: ReadonlySet<string> };

export const livenessKeys = (
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
): LivenessKeys => ({ del: new Set(deleteIds.map(key)), rev: new Set(reviveIds.map(key)) });

// Expand runs to a flat position list (FULL space), mark `deleteIds` dead as
// tombstones (retained, not filtered), splice `content` in immediately after
// `after`, and re-compress adjacent text atoms back into runs. Pure — no Doc
// dependency — so both applyOp (above) and RunStore backends (array-store.ts)
// can call it. Because tombstones stay in the atom list, an insert's `after`
// id is ALWAYS found (it's never truly removed), so placement below is an
// exact-id match — no collapse-point / survivor-counting machinery needed.
// Liveness is a convergent LWW register. Each atom carries
// `(deleted, livenessId)`. A delete or revive of an atom wins — flipping its
// `deleted` and stamping its `livenessId` = `opLivenessId` — ONLY when the op's stamp
// STRICTLY outranks the atom's current `livenessId` by `stampCompare` (clock first,
// then name; an absent current livenessId is −∞, so it is always overridden). Because
// the winner is the stampCompare-MAX op over all ops that ever touched the atom, the outcome is
// independent of application order (deletes and revives commute) — that is the
// convergence guarantee. `opLivenessId` is REQUIRED whenever `deleteIds`/`reviveIds`
// is non-empty (the op's LWW identity); asserted below.
// `spliceRuns` over PRE-KEYED ids. A multi-leaf liveness range (SumTree's
// `tryFastRangeDelete`) splices the SAME op into every leaf it spans, and the op's id
// set does not vary between them -- so keying it inside this function would rebuild an
// identical set once per leaf, making a whole-document delete O(leaves x ids) in string
// allocation while the real work is only O(atoms). On a large real document that was 5.88M
// key builds for 12,932 atoms (471 leaves x 12,665 ids), ~330ms per apply. Callers that
// splice one run-list use `spliceRuns` below and never see this; callers that loop over
// leaves hoist `livenessKeys` out of the loop and call this.
export const spliceRunsWith = (
  runs: readonly Run[],
  keys: LivenessKeys,
  opLivenessId: Stamp | undefined,
  after: InsertRef,
  content: readonly Run[],
): Run[] => {
  const { del, rev } = keys;
  if ((del.size > 0 || rev.size > 0) && opLivenessId === undefined)
    throw new Error("spliceRuns: livenessId is required when deleteIds or reviveIds is non-empty");
  type Atom = { id: PositionId; run: Run; index: number; deleted: boolean; livenessId?: Stamp };
  const atoms: Atom[] = [];
  for (const r of runs)
    for (let i = 0; i < runLength(r); i++) {
      const id = idOfPositionInRun(r, i);
      let deleted = r.deleted === true;
      let livenessId = r.livenessId;
      const k = key(id);
      if (del.has(k) || rev.has(k)) {
        // LWW: the op's stamp must strictly outrank the atom's current one (clock, then name).
        if (livenessId === undefined || stampCompare(opLivenessId!, livenessId) > 0) {
          deleted = del.has(k); // delete → dead, revive → live
          livenessId = opLivenessId;
        }
      }
      atoms.push(livenessId === undefined ? { id, run: r, index: i, deleted } : { id, run: r, index: i, deleted, livenessId });
    }

  const out: Atom[] = [];
  const contentAtoms: Atom[] = [];
  // Inserted atoms get NO livenessId (creation is not a liveness assertion, so any
  // later delete kills freshly-inserted content regardless of the delete op's id).
  // An island run's OWN `livenessId` still rides along (`emitRun` spreads the run), so it is passed
  // back through `withClock` here: a peer-supplied invalid clock on it (Infinity breaks
  // `serialize`) is dropped, as everywhere else. Every backend places content through this loop.
  for (const r of content)
    for (let i = 0; i < runLength(r); i++) {
      const atom: Atom = { id: idOfPositionInRun(r, i), run: r, index: i, deleted: false };
      contentAtoms.push(r.kind !== "text" && r.livenessId !== undefined ? { ...atom, livenessId: withClock(r.livenessId, r.livenessId.clock) } : atom);
    }

  // A loop, not a spread: a spread passes each atom as an argument, and a paste can outnumber the limit.
  if (after === "doc-start") for (const c of contentAtoms) out.push(c);
  for (const a of atoms) {
    out.push(a);
    // Defensive: if `after` were a foreign id (not present in these runs), the
    // insert simply wouldn't be emitted. Unreachable for well-formed ops, since
    // tombstones guarantee any id that was ever present is still present.
    if (after !== "doc-start" && pidEquals(a.id, after)) for (const c of contentAtoms) out.push(c);
  }

  return recompress(out);
};

export const spliceRuns = (
  runs: readonly Run[],
  deleteIds: readonly PositionId[],
  reviveIds: readonly PositionId[],
  opLivenessId: Stamp | undefined,
  after: InsertRef,
  content: readonly Run[],
): Run[] => spliceRunsWith(runs, livenessKeys(deleteIds, reviveIds), opLivenessId, after, content);

// Test-only instrumentation: counts the id -> string keys `spliceRuns` builds, so a
// gate can assert a multi-leaf liveness range costs O(ids + atoms) rather than
// O(leaves x ids) -- i.e. that the delete-key set is built ONCE per op and shared
// across the leaves, not rebuilt inside every leaf's splice. Not part of any public
// contract; same standing as sumtree.ts's debugBuildTreeCount.
let livenessKeyCount = 0;
export const debugLivenessKeyCount = (): number => livenessKeyCount;
export const debugResetLivenessKeyCount = (): void => {
  livenessKeyCount = 0;
};

const key = (p: PositionId): string => {
  livenessKeyCount++;
  return `${p.peer}:${p.counter}`;
};

// Two runs share an LWW identity only when their stamps match INCLUDING the clock.
const livenessEq = stampEquals;

type Atom = { id: PositionId; run: Run; index: number; deleted: boolean; livenessId?: Stamp };

// Emit a non-text run carrying the atom's resolved (deleted, livenessId). Under
// exactOptionalPropertyTypes the livenessId key must be ABSENT (not set to
// undefined) when there is none — so build it conditionally.
const emitRun = <T extends Run>(run: T, deleted: boolean, livenessId: Stamp | undefined): T =>
  livenessId === undefined ? { ...run, deleted } : { ...run, deleted, livenessId };

const recompress = (atoms: Atom[]): Run[] => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind !== "text") { runs.push(emitRun(a.run, a.deleted, a.livenessId)); continue; }
    const ch = a.run.text[a.index]!;
    // Merge only when deleted, attrs, id-contiguity AND livenessId all match — a
    // resurrected span must not merge into a neighbor with a different LWW identity.
    if (last && last.kind === "text" && (last.deleted === true) === a.deleted && last.attrs === a.run.attrs &&
        livenessEq(last.livenessId, a.livenessId) &&
        last.startId.peer === a.id.peer && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else {
      const base = { kind: "text" as const, startId: a.id, text: ch, attrs: a.run.attrs };
      runs.push(a.livenessId === undefined
        ? (a.deleted ? { ...base, deleted: true } : base)
        : (a.deleted ? { ...base, deleted: true, livenessId: a.livenessId } : { ...base, deleted: false, livenessId: a.livenessId }));
    }
  }
  return runs;
};

export const spliceAt = (
  doc: Doc, offset: number, deleteCount: number,
  content?: readonly Run[], after?: InsertRef, path?: Path, livenessId?: PositionId,
): Splice => {
  // `livenessId` is REQUIRED when deleting: it is the LWW identity stamped onto the
  // tombstoned span. Throwing here is what forces every delete call-site to supply one.
  if (deleteCount > 0 && livenessId === undefined)
    throw new Error("spliceAt: livenessId is required when deleteCount > 0");
  const deleteIds: PositionId[] = [];
  for (let i = 0; i < deleteCount; i++) deleteIds.push(positionIdAt(doc, offset + i));
  const left: InsertRef = after ?? (offset === 0 ? "doc-start" : positionIdAt(doc, offset - 1));
  const liveness = deleteCount > 0 ? { livenessId: livenessId! } : {};
  const base = content && content.length
    ? { op: "splice" as const, deleteIds, ...liveness, insert: { after: left, content } }
    : { op: "splice" as const, deleteIds, ...liveness };
  return path && path.length ? { ...base, path } : base;
};

// Resurrect the given tombstoned positions: an LWW-register write with action=live.
// `livenessId` is the op's identity — a revive only takes effect on a position whose
// current livenessId it strictly outranks (so a stale revive loses to a newer delete).
export const revive = (
  _doc: Doc, ids: readonly PositionId[], livenessId: PositionId, path?: Path,
): Splice => {
  const base = { op: "splice" as const, deleteIds: [], reviveIds: ids, livenessId };
  return path && path.length ? { ...base, path } : base;
};
