import type { Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import { positionCount } from "./doc.js";
import { runLength } from "./runs.js";
import { attributesAt, addMark, removeMark } from "./marks.js";
import { resolveAnchor } from "./anchor.js";
import type { Op, MarkChange } from "./ops.js";
import { docAtPath, emptyDoc, type Path } from "./islands.js";
import { findIsland } from "./resolve-island.js";
import { ownSlot } from "./own-slot.js";
import type { Schema } from "./schema.js";
import { defaultSchema } from "./default-schema.js";

const sameMarkValue = (a: unknown, b: unknown): boolean => a === b || (a === undefined && b === undefined);
const pathKey = (p: Path | undefined): string => (p ? JSON.stringify(p) : "");

// Fallback allocator when no shared allocator is threaded in (direct invert/test calls). Same-peer,
// fixed high seed (2M) — mirrors the splice fallback's high seed, and is enough to dominate as long
// as this peer hasn't already burned 2M counters (true for tests / small direct calls). This is the
// allocator-less path only: real undo/redo (history.ts) thread a dominating shared session allocator
// through invert() instead of relying on this fallback.
export const fallbackAlloc = (peer: string): Allocator => createAllocator(peer, 2_000_000);

// Merge/sort [start,end) ranges into disjoint ascending segments.
const mergeRanges = (ranges: readonly [number, number][]): [number, number][] => {
  const sorted = [...ranges].filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
};

// Domain over which a (slot, type) is diffed. "full" = the whole slot (the DEFINITION). "restricted"
// (Task 3) = the union of this type's mark-op spans in D ∪ revived segments.
const diffDomainFor = (
  DSlot: Doc, type: string, slotOps: readonly MarkChange[], revived: readonly [number, number][],
  mode: "full" | "restricted",
): [number, number][] => {
  if (mode === "full") return [[0, positionCount(DSlot)]];
  const spans: [number, number][] = [];
  for (const mc of slotOps) {
    if (mc.markOp.type !== type) continue;
    spans.push([resolveAnchor(DSlot, mc.markOp.start), resolveAnchor(DSlot, mc.markOp.end)]);
  }
  return mergeRanges([...spans, ...revived]);
};

// Emit fresh-id, dominating counter-ops restoring `beforeSlot`'s per-offset value for `type` over the
// offsets of [segStart,segEnd) where beforeSlot and DSlot disagree. Anchored in DSlot (final config).
const emitSegment = (
  beforeSlot: Doc, DSlot: Doc, type: string, segStart: number, segEnd: number,
  alloc: Allocator, path: Path | undefined, out: Op[], schema: Schema,
): void => {
  let runStart = -1;
  let runVal: unknown = undefined;
  const flush = (end: number): void => {
    if (runStart < 0) return;
    const id = alloc.alloc(1)[0]!;
    const m = runVal === undefined
      ? removeMark(DSlot, runStart, end, type, id, undefined, schema)
      : addMark(DSlot, runStart, end, type, id, runVal, undefined, schema);
    out.push(path ? { ...m, path } : m);
    runStart = -1;
  };
  for (let o = segStart; o < segEnd; o++) {
    const va = attributesAt(beforeSlot, o)[type];
    const vd = attributesAt(DSlot, o)[type];
    if (sameMarkValue(va, vd)) { flush(o); continue; }
    if (runStart >= 0 && !sameMarkValue(va, runVal)) flush(o);
    if (runStart < 0) { runStart = o; runVal = va; }
  }
  flush(segEnd);
};

// True when every island on `path` exists in `doc` (a tombstone still exists; a slot never
// written is lazily empty, not absent) — docAtPath's own walk, without its refusal.
const pathExists = (doc: Doc, path: Path): boolean => {
  let d = doc;
  for (const step of path) {
    const hit = findIsland(d, step.islandId);
    if (hit === undefined) return false;
    d = ownSlot(hit.island, step.slotId) ?? emptyDoc();
  }
  return true;
};

// Whole-transaction base-diff: for each touched (path,type), restore `before`'s marks over `D`.
export const diffMarks = (
  before: Doc, D: Doc, ops: readonly Op[], alloc: Allocator, mode: "full" | "restricted" = "full",
  schema: Schema = defaultSchema,
): Op[] => {
  const groups = new Map<string, { path: Path | undefined; marks: MarkChange[]; deleteIds: string[][] }>();
  for (const op of ops) {
    const path = op.path && op.path.length ? (op.path as Path) : undefined;
    const key = pathKey(path);
    let g = groups.get(key);
    if (!g) { g = { path, marks: [], deleteIds: [] }; groups.set(key, g); }
    if (op.op === "mark") g.marks.push(op as MarkChange);
    else if (op.op === "splice" && (op as { deleteIds?: unknown }).deleteIds) {
      const ids = (op as unknown as { deleteIds: { peer: string; counter: number }[] }).deleteIds;
      g.deleteIds.push(ids.map((i) => `${i.peer}:${i.counter}`));
    }
  }
  const out: Op[] = [];
  for (const { path, marks, deleteIds } of groups.values()) {
    if (marks.length === 0) continue;
    // An island on the path that the before-document never held is inserted by this very
    // transaction; its inverse removes it, so there is no earlier mark state to restore.
    if (path && !pathExists(before, path)) continue;
    const beforeSlot = path ? docAtPath(before, path) : before;
    const DSlot = path ? docAtPath(D, path) : D;
    const revived = revivedSegments(DSlot, path, deleteIds.flat());
    const types = new Set(marks.map((m) => m.markOp.type));
    for (const type of types)
      for (const [s, e] of diffDomainFor(DSlot, type, marks, revived, mode))
        emitSegment(beforeSlot, DSlot, type, s, e, alloc, path, out, schema);
  }
  return out;
};

// Offsets in DSlot occupied by the given (revived) atom ids — a safety superset of the diff domain.
const revivedSegments = (DSlot: Doc, _path: Path | undefined, deletedIds: readonly string[]): [number, number][] => {
  if (deletedIds.length === 0) return [];
  const want = new Set(deletedIds);
  const segs: [number, number][] = [];
  let o = 0;
  for (const r of DSlot.store.runs()) {
    if (r.deleted || r.kind !== "text") { if (!r.deleted) o += runLength(r); continue; }
    for (let i = 0; i < r.text.length; i++, o++) {
      const id = `${r.startId.peer}:${r.startId.counter + i}`;
      if (want.has(id)) segs.push([o, o + 1]);
    }
  }
  return segs;
};
