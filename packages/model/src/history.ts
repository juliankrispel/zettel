import type { AgentId, Allocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { apply, invert, compose, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";
import type { Schema } from "./schema.js";
import { defaultSchema } from "./default-schema.js";

export type EntryKind = "edit" | "undo" | "redo";
export interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;            // snapshot tx was applied to — near-free via structural sharing
  readonly undoGroup?: string | undefined; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
  readonly kind: EntryKind;
  readonly invertible: boolean;  // false ⇒ barrier entry (island/path op present)
  readonly unitId: string;       // identity of the edit unit this entry belongs to (edit entries: the
                                  // undoGroup, or a synthetic `unit-<n>`). undo/redo entries carry an inert
                                  // synthetic id this task — Task 2 gives them meaning via `targetUnit`.
  readonly targetUnit?: string | undefined; // undo/redo entries: the unitId being cancelled/restored.
                                  // Unset by today's commit/undo/redo (Task 2 stamps it); net-derivation
                                  // below is written against the eventual shape.
}
export interface History {
  readonly log: readonly HistoryEntry[];       // local edits + committed undos/redos, oldest→newest (append-only)
  readonly agent: AgentId;
  readonly maxDepth: number;
  readonly nextUnit: number;                    // monotonic id source for synthetic unitIds (pure)
}
export const emptyHistory = (agent: AgentId, opts?: { maxDepth?: number }): History =>
  Object.freeze({ log: [], agent, maxDepth: opts?.maxDepth ?? 100, nextUnit: 0 });

// Drop oldest entries past maxDepth, releasing their `base` snapshots for GC. Never
// touches the head (where redo eligibility lives), never reorders.
const evict = (log: HistoryEntry[], maxDepth: number): HistoryEntry[] =>
  log.length <= maxDepth ? log : log.slice(log.length - maxDepth);

export const commit = (h: History, t: Transaction, base: Doc): History => {
  const inv = invert(t, base); // barrier probe only; ids not needed here
  const synthesized = t.meta.undoGroup === undefined;
  // INVARIANT: `unitId` must be unique per edit UNIT. `netUndone`/`topUnitToUndo`/`topUnitToRedo`
  // key liveness on it, so a caller must NOT reuse one `undoGroup` string across two NON-contiguous
  // bursts — that would conflate their liveness (undoing one would read as both undone). The view
  // mints `group-${seq++}` monotonically, so it holds; synthetic singletons use the monotonic `unit-${n}`.
  const unitId = t.meta.undoGroup ?? `unit-${h.nextUnit}`; // grouped edits share the undoGroup as unitId
  const entry: HistoryEntry = Object.freeze({ tx: t, base, undoGroup: t.meta.undoGroup, kind: "edit" as const, invertible: !inv.barrier, unitId });
  const log = evict([...h.log, entry], h.maxDepth); // tail-only eviction (Step 6)
  // Redo eligibility is log-derived (topUnitToRedo): appending this fresh "edit" entry after any
  // prior undo makes those undone units un-redoable — no `redoable` stack to clear (retired).
  return Object.freeze({ ...h, log, nextUnit: synthesized ? h.nextUnit + 1 : h.nextUnit });
};

// Pop the top undo UNIT: the maximal run of trailing "edit" entries sharing a defined
// undoGroup, or a single entry if undefined/undo-kind. A barrier entry is its own unit
// and is UNCROSSABLE: undo of a barrier is a deterministic no-op.
export const topUnit = (log: readonly HistoryEntry[]): HistoryEntry[] => {
  const last = log[log.length - 1];
  if (!last) return [];
  if (!last.invertible) return [last]; // barrier: always its own unit, regardless of undoGroup (spec §D)
  if (last.undoGroup === undefined) return [last];
  const unit: HistoryEntry[] = [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (!e.invertible) break; // never sweep a barrier into an adjacent unit
    if (e.undoGroup === last.undoGroup && e.kind === last.kind) unit.unshift(e); else break;
  }
  return unit;
};

// Entries strictly AFTER a unit in the log, by reference-identity of the unit's LAST entry.
// The unit entries are the very objects held in `log` (topUnitToUndo/topUnitToRedo return
// references), so `lastIndexOf` locates the unit's tail exactly. In the append-only model
// the unit is NEVER spliced out, so this reference is always present.
const entriesStrictlyAfter = (
  log: readonly HistoryEntry[],
  unitEntries: readonly HistoryEntry[],
): readonly HistoryEntry[] => {
  const last = unitEntries[unitEntries.length - 1];
  if (last === undefined) return [];
  const idx = log.lastIndexOf(last);
  return idx < 0 ? [] : log.slice(idx + 1);
};

// RECONCILE-over-live (the multi-level extension of the undo slice's outcome-2). U is the
// composed inverse of the target unit; rebase it over the entries strictly after that unit
// that are `kind:"edit"` AND whose unit is CURRENTLY LIVE (net-undone === 0). An already-undone
// intervening edit's effect is NOT in the current doc, so rebasing U over it would OVER-rebase —
// it must be excluded.
//
// DORMANT under the current API: for SEQUENTIAL undo/redo (this slice), `afterLive` is provably
// ALWAYS empty → this is the identity. Reason: `undo` targets `topUnitToUndo` = the MOST-RECENT
// live edit unit, so no live edit can follow it; `redo` targets the latest undo whose successor
// has no edit. So the `rebase` branch never fires and is unexercised by the walk fuzz (verified:
// instrumenting it warns zero times across the whole undo suite). It is the pre-built machinery
// for the DEFERRED *selective* (non-contiguous) undo case — undoing an older unit while newer
// units stay live → `afterLive` non-empty. That path is NOT validated by this slice; the
// selective-undo slice owns proving it. Kept (not stripped) per the undo slice's "free for later"
// design, with this honesty note so the dormancy is explicit, not silently trusted.
const reconcileOverLive = (h: History, unitEntries: readonly HistoryEntry[], U: Transaction): Transaction => {
  const net = netUndone(h.log);
  const afterLive = entriesStrictlyAfter(h.log, unitEntries).filter(
    (e) => e.kind === "edit" && (net.get(e.unitId) ?? 0) === 0,
  );
  return afterLive.reduce((acc, e) => rebase(acc, e.tx), U);
};

// An undo or redo is a FRESH write: it is stamped with the clock its caller chose, so it wins a
// last-writer-wins race by being the later write. `invert`/`compose`/`rebase` copy the ORIGINAL
// transaction's meta (clock included), so the restamp happens here, once, on the transaction
// that is both applied and stored. Clock 0 leaves the key absent, as for any clockless write.
const stamped = (t: Transaction, clock: number): Transaction => {
  const { clock: _old, ...rest } = t.meta;
  return { ...t, meta: clock === 0 ? rest : { ...rest, clock } };
};

export const undo = (
  h: History, doc: Doc, alloc: Allocator, clock: number, schema: Schema = defaultSchema,
): { doc: Doc; history: History } => {
  if (alloc.agent !== h.agent) throw new Error("undo: allocator agent must match history agent");
  // Walk the log-derived frontier: the most-recent LIVE edit unit (NOT the tail), so a second
  // consecutive undo reaches the edit BELOW the just-undone one instead of toggling it back.
  const unit = topUnitToUndo(h.log);
  if (unit.length === 0) return { doc, history: h };
  if (unit.some((e) => !e.invertible)) return { doc, history: h }; // barrier: uncrossable no-op

  // Group undo: U = compose(inv(tN, baseN), …, inv(t1, base1)) — reverse order, each vs its OWN base.
  const invs = [...unit].reverse().map((e) => {
    const r = invert(e.tx, e.base, alloc, schema); // r.barrier already excluded above
    return (r as { barrier: false; tx: Transaction }).tx;
  });
  let U = invs.reduce((acc, x) => (acc ? compose(acc, x) : x));

  // RECONCILE over the currently-LIVE edits strictly after the unit (multi-level outcome-2).
  U = stamped(reconcileOverLive(h, unit, U), clock);

  const preUndoDoc = doc;
  const doc2 = apply(doc, U);
  // APPEND (never splice out): an "undo"-kind entry stamping targetUnit = the undone unit's id,
  // so net-derivation stays correct across multiple undos/redos. The entry's own unitId is a
  // fresh synthetic id (undo entries are not themselves undo targets).
  const undoEntry: HistoryEntry = Object.freeze({ tx: U, base: preUndoDoc, undoGroup: undefined, kind: "undo" as const, invertible: true, unitId: `unit-${h.nextUnit}`, targetUnit: unit[0]!.unitId });
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...h.log, undoEntry], nextUnit: h.nextUnit + 1 }),
  };
};

export const redo = (
  h: History, doc: Doc, alloc: Allocator, clock: number, schema: Schema = defaultSchema,
): { doc: Doc; history: History } => {
  if (alloc.agent !== h.agent) throw new Error("redo: allocator agent must match history agent");
  // Log-derived redo frontier: the most-recently-undone-not-redone unit + its undo entry.
  const top = topUnitToRedo(h.log);
  if (!top) return { doc, history: h }; // nothing undone, or a fresh edit cleared redo
  const { unit, undoEntry } = top;
  if (undoEntry.targetUnit === undefined) return { doc, history: h }; // defensive; topUnitToRedo guarantees it
  const r = invert(undoEntry.tx, undoEntry.base, alloc, schema); // invert the undo one level up = re-apply the edit
  if (r.barrier) return { doc, history: h }; // undo entries are always invertible; defensive
  let R = r.tx;
  // RECONCILE the re-applied edit over the currently-LIVE edits strictly after the unit — the
  // symmetric counterpart to undo's reconcile.
  R = stamped(reconcileOverLive(h, unit, R), clock);
  const doc2 = apply(doc, R);
  // APPEND a "redo"-kind entry stamping targetUnit = the restored unit's id (net += -1 for it).
  const redoEntry: HistoryEntry = Object.freeze({ tx: R, base: doc, undoGroup: undefined, kind: "redo" as const, invertible: true, unitId: `unit-${h.nextUnit}`, targetUnit: undoEntry.targetUnit });
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...h.log, redoEntry], nextUnit: h.nextUnit + 1 }),
  };
};

// --- Log-derived frontier (net-derivation) ------------------------------------------------
//
// THIS task adds these as pure, additive functions over `log` — undo()/redo() above are NOT
// wired to them yet (Task 2). They are written against the eventual shape where undo/redo
// entries are APPENDED to the log (never spliced out) and stamp `targetUnit`, so a unit's
// current liveness can be recovered purely from the log's entries instead of from mutable
// `redoable` state.

// Net (undos - redos) per unit id across the whole log. A unit is LIVE iff net === 0.
const netUndone = (log: readonly HistoryEntry[]): Map<string, number> => {
  const net = new Map<string, number>();
  for (const e of log) {
    if (e.targetUnit === undefined) continue;
    if (e.kind === "undo") net.set(e.targetUnit, (net.get(e.targetUnit) ?? 0) + 1);
    else if (e.kind === "redo") net.set(e.targetUnit, (net.get(e.targetUnit) ?? 0) - 1);
  }
  return net;
};

// The most-recent LIVE edit unit: walk "edit"-kind entries from the tail, grouping
// contiguous runs sharing a unitId, and return the first (most recent) group whose net === 0.
// Groups with net !== 0 (currently undone) are skipped over so an older live unit surfaces.
//
// BARRIER handling mirrors `topUnit`: a non-invertible edit entry is always its own unit and
// UNCROSSABLE — the walk returns it immediately (regardless of its net, which is always 0
// since a barrier is never undoable) rather than skipping past it to look further back.
//
// k=1 preservation: on a log of only "edit" entries (no undo/redo ever committed), every net
// lookup is 0 (no targetUnit exists in the log at all), so the very first group examined —
// the tail unit — is returned immediately. That is byte-for-byte what `topUnit` returns.
export const topUnitToUndo = (log: readonly HistoryEntry[]): HistoryEntry[] => {
  const net = netUndone(log);
  const edits = log.filter((e) => e.kind === "edit");
  let i = edits.length - 1;
  while (i >= 0) {
    const last = edits[i]!;
    if (!last.invertible) return [last]; // barrier: its own unit, stops the walk
    const unit: HistoryEntry[] = [last];
    let j = i - 1;
    while (j >= 0) {
      const e = edits[j]!;
      if (!e.invertible) break; // never sweep a barrier into an adjacent unit
      if (e.unitId !== last.unitId) break;
      unit.unshift(e);
      j--;
    }
    if ((net.get(last.unitId) ?? 0) === 0) return unit; // live: this is the frontier
    i = j; // undone: skip past this whole unit and keep walking back
  }
  return [];
};

// The redo frontier: among currently-undone units (net > 0), the one whose LATEST "undo"
// entry targeting it sits latest in the log — i.e. the most-recently-undone, not-yet-redone
// unit — plus that undo entry itself (Task 2 inverts it to perform the redo).
//
// redo-branch rule (pin 2): a fresh edit committed after that undo entry makes the undone
// unit un-redoable (the log-derived replacement for a cleared `redoable` stack), so if ANY "edit" entry appears
// later in the log than the winning undo entry, there is nothing to redo — return null. Since
// the winning undo entry is, by construction, the LATEST live-undo in the whole log, this
// check is global: if it fails for the winner it would fail for every older undone unit too.
export const topUnitToRedo = (
  log: readonly HistoryEntry[],
): { unit: HistoryEntry[]; undoEntry: HistoryEntry } | null => {
  const net = netUndone(log);
  let winnerIdx = -1;
  let winner: HistoryEntry | undefined;
  for (let i = 0; i < log.length; i++) {
    const e = log[i]!;
    if (e.kind !== "undo" || e.targetUnit === undefined) continue;
    if ((net.get(e.targetUnit) ?? 0) <= 0) continue; // not currently undone
    if (i > winnerIdx) { winnerIdx = i; winner = e; }
  }
  if (!winner || winner.targetUnit === undefined) return null;
  for (let i = winnerIdx + 1; i < log.length; i++) {
    if (log[i]!.kind === "edit") return null; // redo cleared by a later fresh edit
  }
  const unit = log.filter((e) => e.kind === "edit" && e.unitId === winner.targetUnit);
  return { unit, undoEntry: winner };
};
