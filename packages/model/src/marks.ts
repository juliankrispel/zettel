import type { PositionId } from "./ids.js";
import type { Anchor } from "./anchor.js";
import { pidCompare } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import { anchorAt, resolveAnchor, type Bias } from "./anchor.js";
import { offsetOf } from "./doc.js";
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
  blockType: { startBias: "before", endBias: "after" },
  parent: { startBias: "before", endBias: "after" },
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

export const blockTypeAt = (doc: Doc, markerOffset: number): string | undefined => {
  const v = attributesAt(doc, markerOffset)["blockType"];
  return typeof v === "string" ? v : undefined;
};

export const parentAt = (doc: Doc, markerOffset: number): PositionId | "root" | undefined => {
  const v = attributesAt(doc, markerOffset)["parent"];
  if (v === "root") return "root";
  if (v && typeof v === "object" && "agent" in (v as object)) return v as PositionId;
  return undefined;
};

export const turnInto = (doc: Doc, markerId: PositionId, blockType: string, id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("turnInto: marker not found");
  return addMark(doc, off, off + 1, "blockType", id, blockType, path);
};

export const indent = (doc: Doc, markerId: PositionId, parent: PositionId | "root", id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("indent: marker not found");
  return addMark(doc, off, off + 1, "parent", id, parent, path);
};
