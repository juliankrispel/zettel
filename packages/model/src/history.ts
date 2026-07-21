import type { AgentId } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { apply, invert, compose, type Transaction } from "./transaction.js";
import { rebase } from "./rebase.js";

export type EntryKind = "edit" | "undo" | "redo";
export interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;            // snapshot tx was applied to — near-free via structural sharing (ADR 009)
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
  readonly log: readonly HistoryEntry[];       // local edits + committed undos, oldest→newest
  readonly redoable: readonly HistoryEntry[];   // undone units available to redo (LIFO), each an "undo" entry
  readonly agent: AgentId;
  readonly nextCounter: number;                 // monotonic id source for undo counter-ops (pure)
  readonly maxDepth: number;
  readonly nextUnit: number;                    // monotonic id source for synthetic unitIds (pure)
}
export const emptyHistory = (agent: AgentId, opts?: { maxDepth?: number; counterStart?: number }): History =>
  Object.freeze({ log: [], redoable: [], agent, nextCounter: opts?.counterStart ?? 1_000_000, maxDepth: opts?.maxDepth ?? 100, nextUnit: 0 });

// Drop oldest entries past maxDepth, releasing their `base` snapshots for GC. Never
// touches the head (where redo eligibility lives), never reorders.
const evict = (log: HistoryEntry[], maxDepth: number): HistoryEntry[] =>
  log.length <= maxDepth ? log : log.slice(log.length - maxDepth);

export const commit = (h: History, t: Transaction, base: Doc): History => {
  const inv = invert(t, base); // barrier probe only; ids not needed here
  const synthesized = t.meta.undoGroup === undefined;
  const unitId = t.meta.undoGroup ?? `unit-${h.nextUnit}`; // grouped edits share the undoGroup as unitId
  const entry: HistoryEntry = Object.freeze({ tx: t, base, undoGroup: t.meta.undoGroup, kind: "edit" as const, invertible: !inv.barrier, unitId });
  const log = evict([...h.log, entry], h.maxDepth); // tail-only eviction (Step 6)
  return Object.freeze({ ...h, log, redoable: [], nextUnit: synthesized ? h.nextUnit + 1 : h.nextUnit }); // a fresh edit clears redo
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
  // unitId/targetUnit: THIS task does not wire undo/redo into the net-derivation frontier
  // (Task 2 does) — the synthetic unitId here is inert, just satisfying the (now-required)
  // field; targetUnit is intentionally left unset.
  const undoEntry: HistoryEntry = Object.freeze({ tx: U, base: preUndoDoc, undoGroup: undefined, kind: "undo" as const, invertible: true, unitId: `unit-${h.nextUnit}` });
  const remaining = h.log.slice(0, h.log.length - unit.length);
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...remaining, undoEntry], redoable: [...h.redoable, undoEntry], nextCounter: h.nextCounter + usedIds, nextUnit: h.nextUnit + 1 }),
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
  // NOTE (mislabel, unchanged this task): this is semantically a REDO, but per the brief it
  // still gets `kind: "undo"` until Task 2 switches it to `kind: "redo"` and wires it into
  // net-derivation. unitId is inert here for the same reason as in `undo` above.
  const redoEntry: HistoryEntry = Object.freeze({ tx: r.tx, base: doc, undoGroup: undefined, kind: "undo" as const, invertible: true, unitId: `unit-${h.nextUnit}` });
  return {
    doc: doc2,
    history: Object.freeze({ ...h, log: [...h.log, redoEntry], redoable: h.redoable.slice(0, -1), nextCounter: h.nextCounter + usedIds, nextUnit: h.nextUnit + 1 }),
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
// unit un-redoable (mirrors `commit` clearing `redoable`), so if ANY "edit" entry appears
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
