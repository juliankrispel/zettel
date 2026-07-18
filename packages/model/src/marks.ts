import type { PositionId } from "./ids.js";
import type { Anchor } from "./anchor.js";
import { pidCompare } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import { anchorAt, resolveAnchor, type Bias } from "./anchor.js";
import type { Doc } from "./doc.js";
import type { MarkChange } from "./ops.js";
import type { Path } from "./islands.js";

export type MarkOpId = PositionId;
export type MarkAction = "add" | "remove";
export interface MarkOp {
  readonly id: MarkOpId;
  readonly type: string;
  readonly action: MarkAction;
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: unknown;
}

export const attributesAt = (doc: Doc, offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue; // half-open [s, e)
    const cur = winner.get(op.type);
    if (cur === undefined || pidCompare(op.id, cur.id) > 0) winner.set(op.type, op);
  }
  const out: Record<string, unknown> = {};
  for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
  return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
};

export interface MarkTypeConfig { readonly startBias: Bias; readonly endBias: Bias }
// Default is expanding (bold-like): start binds "after", end binds "before".
export const DEFAULT_MARK_CONFIG: MarkTypeConfig = { startBias: "after", endBias: "before" };
export const markConfig: Readonly<Record<string, MarkTypeConfig>> = {
  link: { startBias: "before", endBias: "after" }, // non-expanding
};
export const configFor = (type: string): MarkTypeConfig => markConfig[type] ?? DEFAULT_MARK_CONFIG;

export const addMark = (
  doc: Doc, from: number, to: number, type: string, id: MarkOpId, value?: unknown, path?: Path,
): MarkChange => {
  const c = configFor(type);
  const start = anchorAt(doc, from, c.startBias);
  const end = anchorAt(doc, to, c.endBias);
  const markOp: MarkOp = value === undefined
    ? { id, type, action: "add", start, end }
    : { id, type, action: "add", start, end, value };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};

export const removeMark = (
  doc: Doc, from: number, to: number, type: string, id: MarkOpId, path?: Path,
): MarkChange => {
  const c = configFor(type);
  const markOp: MarkOp = { id, type, action: "remove", start: anchorAt(doc, from, c.startBias), end: anchorAt(doc, to, c.endBias) };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};
