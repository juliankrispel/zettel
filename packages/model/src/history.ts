import type { PeerId, Allocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { apply, invert, compose, type Transaction } from "./transaction.js";
import type { Schema } from "./schema.js";

export type EntryKind = "edit" | "undo" | "redo";
export interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;            // snapshot tx was applied to. A sumTree store shares every node and index entry its
                                  // edit did not copy, so it pins only its edit's root-to-leaf paths (plus the markOps
                                  // array a mark op copies; a splice shares its predecessor's).
  readonly undoGroup?: string | undefined; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
  readonly kind: EntryKind;
  readonly unitId: string;      // identity of the edit unit this entry belongs to (edit entries: the
                                  // undoGroup, or a synthetic `unit-<n>`). undo/redo entries carry an inert
                                  // synthetic id; what they act on is `targetUnit`.
  readonly targetUnit?: string | undefined; // undo/redo entries: the unitId being cancelled/restored.
                                  // Unset on edit entries.
}
export interface History {
  readonly log: readonly HistoryEntry[];       // local edits + committed undos/redos, oldest→newest (append-only)
  readonly peer: PeerId;
  readonly maxDepth: number;
  readonly nextUnit: number;                    // monotonic id source for synthetic unitIds (pure)
}
export const emptyHistory = (peer: PeerId, opts?: { maxDepth?: number }): History =>
  Object.freeze({ log: [], peer, maxDepth: opts?.maxDepth ?? 100, nextUnit: 0 });

// Remove matched (undo, redo) pairs for the same targetUnit strictly before the tail entry.
// Preserves `log[log.length - 1]`, `netUndone`, `topUnitToUndo`, and `topUnitToRedo` identically,
// preventing repeated undo/redo toggling from retaining unbounded `base` Doc snapshots.
const compactCancelled = (log: HistoryEntry[]): HistoryEntry[] => {
  if (log.length < 3) return log;
  const drop = new Set<number>();
  const pendingUndo = new Map<string, number[]>();
  for (let i = 0; i < log.length - 1; i++) {
    const e = log[i]!;
    if (e.targetUnit === undefined) continue;
    if (e.kind === "undo") {
      const stack = pendingUndo.get(e.targetUnit) ?? [];
      stack.push(i);
      pendingUndo.set(e.targetUnit, stack);
    } else if (e.kind === "redo") {
      const stack = pendingUndo.get(e.targetUnit);
      if (stack && stack.length > 0) {
        drop.add(stack.pop()!);
        drop.add(i);
      }
    }
  }
  if (drop.size === 0) return log;
  return log.filter((_, i) => !drop.has(i));
};

// Drop oldest entries past maxDepth, releasing their `base` snapshots for GC. Never
// touches the head (where redo eligibility lives), never reorders, and never splits a
// contiguous `"edit"` `unitId` group in half (evicting the whole split group, or keeping
// it intact if it is the sole remaining edit unit).
const evict = (log: HistoryEntry[], maxDepth: number): HistoryEntry[] => {
  if (maxDepth <= 0) return [];
  if (log.length <= maxDepth) return log;
  let start = log.length - maxDepth;
  if (
    start > 0 &&
    log[start - 1]!.kind === "edit" &&
    log[start]!.kind === "edit" &&
    log[start]!.unitId === log[start - 1]!.unitId
  ) {
    const splitId = log[start]!.unitId;
    let cut = start;
    while (cut < log.length && log[cut]!.kind === "edit" && log[cut]!.unitId === splitId) cut++;
    if (cut < log.length) start = cut;
    else {
      while (start > 0 && log[start - 1]!.kind === "edit" && log[start - 1]!.unitId === splitId) start--;
    }
  }
  return log.slice(start);
};

export const commit = (h: History, t: Transaction, base: Doc): History => {
  const synthesized = t.meta.undoGroup === undefined;
  // INVARIANT: `unitId` must be unique per edit UNIT. `netUndone`/`topUnitToUndo`/`topUnitToRedo`
  // key liveness on it, so a caller must NOT reuse one `undoGroup` string across two NON-contiguous
  // bursts — that would conflate their liveness (undoing one would read as both undone). The view
  // mints `group-${seq++}` monotonically, so it holds; synthetic singletons use the monotonic `unit-${n}`.
  const unitId = t.meta.undoGroup ?? `unit-${h.nextUnit}`; // grouped edits share the undoGroup as unitId
  const entry: HistoryEntry = Object.freeze({ tx: t, base, undoGroup: t.meta.undoGroup, kind: "edit" as const, unitId });
  const log = evict(compactCancelled([...h.log, entry]), h.maxDepth); // tail-only eviction
  // Redo eligibility is log-derived (topUnitToRedo): appending this fresh "edit" entry after any
  // prior undo makes those undone units un-redoable — no `redoable` stack to clear (retired).
  return Object.freeze({ ...h, log, nextUnit: synthesized ? h.nextUnit + 1 : h.nextUnit });
};

// An undo or redo is a FRESH write: it is stamped with the clock its caller chose, so it wins a
// last-writer-wins race by being the later write. `invert`/`compose` copy the ORIGINAL
// transaction's meta (clock included), so the restamp happens here, once, on the transaction
// that is both applied and stored. Clock 0 leaves the key absent, as for any clockless write.
const stamped = (t: Transaction, clock: number): Transaction => {
  const { clock: _old, ...rest } = t.meta;
  return { ...t, meta: clock === 0 ? rest : { ...rest, clock } };
};

export const undo = (
  h: History, doc: Doc, alloc: Allocator, clock: number, schema: Schema,
): { doc: Doc; history: History } => {
  if (alloc.peer !== h.peer) throw new Error("undo: allocator peer must match history peer");
  // Walk the log-derived frontier: the most-recent LIVE edit unit (NOT the tail), so a second
  // consecutive undo reaches the edit BELOW the just-undone one instead of toggling it back.
  const unit = topUnitToUndo(h.log);
  if (unit.length === 0) return { doc, history: h };

  // Group undo: U = compose(inv(tN, baseN), …, inv(t1, base1)) — reverse order, each vs its OWN base.
  const invs = [...unit].reverse().map((e) => invert(e.tx, e.base, alloc, schema));
  const U = stamped(invs.reduce((acc, x) => (acc ? compose(acc, x) : x)), clock);

  const preUndoDoc = doc;
  const doc2 = apply(doc, U);
  // APPEND (never splice out): an "undo"-kind entry stamping targetUnit = the undone unit's id,
  // so net-derivation stays correct across multiple undos/redos. The entry's own unitId is a
  // fresh synthetic id (undo entries are not themselves undo targets).
  const undoEntry: HistoryEntry = Object.freeze({ tx: U, base: preUndoDoc, undoGroup: undefined, kind: "undo" as const, unitId: `unit-${h.nextUnit}`, targetUnit: unit[0]!.unitId });
  const log = evict(compactCancelled([...h.log, undoEntry]), h.maxDepth * 2 + 1);
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log, nextUnit: h.nextUnit + 1 }),
  };
};

export const redo = (
  h: History, doc: Doc, alloc: Allocator, clock: number, schema: Schema,
): { doc: Doc; history: History } => {
  if (alloc.peer !== h.peer) throw new Error("redo: allocator peer must match history peer");
  // Log-derived redo frontier: the most-recently-undone-not-redone unit + its undo entry.
  const top = topUnitToRedo(h.log);
  if (!top) return { doc, history: h }; // nothing undone, or a fresh edit cleared redo
  const { undoEntry } = top;
  if (undoEntry.targetUnit === undefined) return { doc, history: h }; // defensive; topUnitToRedo guarantees it
  // Invert the undo one level up = re-apply the edit.
  const R = stamped(invert(undoEntry.tx, undoEntry.base, alloc, schema), clock);
  const doc2 = apply(doc, R);
  // APPEND a "redo"-kind entry stamping targetUnit = the restored unit's id (net += -1 for it).
  const redoEntry: HistoryEntry = Object.freeze({ tx: R, base: doc, undoGroup: undefined, kind: "redo" as const, unitId: `unit-${h.nextUnit}`, targetUnit: undoEntry.targetUnit });
  const log = evict(compactCancelled([...h.log, redoEntry]), h.maxDepth * 2 + 1);
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log, nextUnit: h.nextUnit + 1 }),
  };
};

// --- Log-derived frontier (net-derivation) ------------------------------------------------
//
// Pure functions over `log`. Undo/redo entries are APPENDED to the log (never spliced out)
// and stamp `targetUnit`, so a unit's current liveness is recovered purely from the log's
// entries, with no mutable redo stack.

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
// On a log of only "edit" entries every net lookup is 0, so the tail unit is returned.
export const topUnitToUndo = (log: readonly HistoryEntry[]): HistoryEntry[] => {
  const net = netUndone(log);
  const edits = log.filter((e) => e.kind === "edit");
  let i = edits.length - 1;
  while (i >= 0) {
    const last = edits[i]!;
    const unit: HistoryEntry[] = [last];
    let j = i - 1;
    while (j >= 0) {
      const e = edits[j]!;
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
// unit — plus that undo entry itself (`redo` inverts it).
//
// Redo-branch rule: a fresh edit committed after that undo entry makes the undone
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
