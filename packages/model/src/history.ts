import type { AgentId } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { apply, invert, compose, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";

export type EntryKind = "edit" | "undo";
export interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;            // snapshot tx was applied to — near-free via structural sharing (ADR 009)
  readonly undoGroup?: string | undefined; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
  readonly kind: EntryKind;
  readonly invertible: boolean;  // false ⇒ barrier entry (island/path op present)
}
export interface History {
  readonly log: readonly HistoryEntry[];       // local edits + committed undos, oldest→newest
  readonly redoable: readonly HistoryEntry[];   // undone units available to redo (LIFO), each an "undo" entry
  readonly agent: AgentId;
  readonly nextCounter: number;                 // monotonic id source for undo counter-ops (pure)
  readonly maxDepth: number;
}
export const emptyHistory = (agent: AgentId, opts?: { maxDepth?: number; counterStart?: number }): History =>
  Object.freeze({ log: [], redoable: [], agent, nextCounter: opts?.counterStart ?? 1_000_000, maxDepth: opts?.maxDepth ?? 100 });

// Drop oldest entries past maxDepth, releasing their `base` snapshots for GC. Never
// touches the head (where redo eligibility lives), never reorders.
const evict = (log: HistoryEntry[], maxDepth: number): HistoryEntry[] =>
  log.length <= maxDepth ? log : log.slice(log.length - maxDepth);

export const commit = (h: History, t: Transaction, base: Doc): History => {
  const inv = invert(t, base); // barrier probe only; ids not needed here
  const entry: HistoryEntry = Object.freeze({ tx: t, base, undoGroup: t.meta.undoGroup, kind: "edit" as const, invertible: !inv.barrier });
  const log = evict([...h.log, entry], h.maxDepth); // tail-only eviction (Step 6)
  return Object.freeze({ ...h, log, redoable: [] }); // a fresh edit clears redo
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

// OUTCOME 2: rebase U over this agent's OWN edits AFTER the unit. `topUnit` always returns the
// TAIL of the log, so for every undo THIS task exposes there are NO entries after the unit → this
// is the identity. The reduce is kept (correctly sliced) so a later slice that exposes selective
// undo of a NON-tail unit gets the real rebase for free. NOTE the slice: entries strictly AFTER the
// unit = log.slice(cut + unit.length); slicing at `cut` alone would wrongly rebase U (= inv(unit))
// over the unit's OWN ops — never do that.
const reconcile = (h: History, unit: readonly HistoryEntry[], U: Transaction): Transaction => {
  const cut = h.log.length - unit.length;
  const afterUnit = h.log.slice(cut + unit.length).filter((e) => e.kind === "edit"); // empty for a tail unit
  return afterUnit.reduce((acc, e) => rebase(acc, e.tx), U);
};

export const undo = (h: History, doc: Doc): { doc: Doc; history: History } => {
  const unit = topUnit(h.log);
  if (unit.length === 0) return { doc, history: h };
  if (unit.some((e) => !e.invertible)) return { doc, history: h }; // barrier: uncrossable no-op

  // Group undo: U = compose(inv(tN, baseN), …, inv(t1, base1)) — reverse order, each vs its OWN base.
  const alloc = createAllocator(h.agent, h.nextCounter);
  const invs = [...unit].reverse().map((e) => {
    const r = invert(e.tx, e.base, alloc); // r.barrier already excluded above
    return (r as { barrier: false; tx: Transaction }).tx;
  });
  let U = invs.reduce((acc, x) => (acc ? compose(acc, x) : x));

  // RECONCILE against the current doc per Task 1's outcome:
  //  · outcome 1 (order-free): U applies directly — no rebase.
  //  · outcome 2: rebase U over this agent's OWN subsequent local edits after the unit.
  //  · outcome 3: (documented) rebase over everything — requires storing remote txns; out of scope,
  //    fall back to outcome 2 + a war-story note.
  U = reconcile(h, unit, U); // implements the selected branch (see dispatch note)

  // Allocator ids consumed by invert: one per emitted mark-change op AND one per
  // inverted-insert splice (its LWW livenessId). Advancing nextCounter by this keeps
  // subsequent undos' ids collision-free.
  const usedIds = U.ops.filter((o) => o.op === "mark" || (o.op === "splice" && o.livenessId !== undefined)).length;
  const preUndoDoc = doc;
  const doc2 = apply(doc, U);
  const undoEntry: HistoryEntry = Object.freeze({ tx: U, base: preUndoDoc, undoGroup: undefined, kind: "undo" as const, invertible: true });
  const remaining = h.log.slice(0, h.log.length - unit.length);
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...remaining, undoEntry], redoable: [...h.redoable, undoEntry], nextCounter: h.nextCounter + usedIds }),
  };
};

export const redo = (h: History, doc: Doc): { doc: Doc; history: History } => {
  const entry = h.redoable[h.redoable.length - 1];
  if (!entry) return { doc, history: h };
  const alloc = createAllocator(h.agent, h.nextCounter);
  const r = invert(entry.tx, entry.base, alloc); // entry.base = doc-before-the-undo; SAME code path, SAME gates
  if (r.barrier) return { doc, history: h }; // undo entries are always invertible; defensive
  const usedIds = r.tx.ops.filter((o) => o.op === "mark" || (o.op === "splice" && o.livenessId !== undefined)).length;
  const doc2 = apply(doc, r.tx);
  const redoEntry: HistoryEntry = Object.freeze({ tx: r.tx, base: doc, undoGroup: undefined, kind: "undo" as const, invertible: true });
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...h.log, redoEntry], redoable: h.redoable.slice(0, -1), nextCounter: h.nextCounter + usedIds }),
  };
};
