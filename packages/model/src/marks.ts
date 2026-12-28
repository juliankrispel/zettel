import type { PositionId, Stamp } from "./ids.js";
import type { Anchor } from "./anchor.js";
import { serializePositionId } from "./ids.js";
import type { Attrs } from "./attrs.js";
import { anchorAt, type Bias, type Positions } from "./anchor.js";
import { offsetOf } from "./doc.js";
import type { Doc } from "./doc.js";
import type { MarkChange } from "./ops.js";
import type { Path } from "./islands.js";
import type { Schema } from "./schema.js";

// A stamp: the writing transaction's clock rides on the id (absent at 0), so the winner picks
// compare clock first, name second. Identity (`pidEquals`, `serializePositionId`) ignores it.
export type MarkOpId = Stamp;
export type MarkAction = "add" | "remove";
/** One mark change a document holds: a mark of `type` added over, or removed from, the text
 *  between two anchors. Read winning claims via `winningMarkAt(doc, offset, type)`. */
export interface MarkOp {
  /** The change's name: its writer's id, with its clock. */
  readonly id: MarkOpId;
  /** The mark's (or block attribute's) name. */
  readonly type: string;
  /** Whether it puts the mark on or takes it off. */
  readonly action: MarkAction;
  /** Where it starts. */
  readonly start: Anchor;
  /** Where it ends. */
  readonly end: Anchor;
  /** The mark's value, for a mark that has one. */
  readonly value?: unknown;
  // Retirement by name. Present ⇒ this remove RETIRES the op it names and does not
  // compete in the (type, start, end) key. Absent ⇒ legacy key-form: an LWW competitor within
  // the key, semantics frozen exactly as they were. Both forms are readable forever.
  /** On a remove: the change it takes back, by name. */
  readonly target?: MarkOpId;
}

// The grow-only retired set: membership is order-free, commutative and idempotent
// — convergent by construction, with no clock and no comparison. This is the text-tombstone
// mechanism extended one clause: positions die by name (livenessId), and now claims do too.
// Keyed by the SERIALIZED id because PositionId is a structural object and Set uses reference
// identity.
export const retiredSet = (ops: readonly MarkOp[]): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const op of ops) {
    if (op.action === "remove" && op.target !== undefined) out.add(serializePositionId(op.target));
  }
  return out;
};

// An op is a live claim iff it is not itself an id-form remove (those are retirements, never
// claims) and no remove has named it.
export const isLiveClaim = (op: MarkOp, retired: ReadonlySet<string>): boolean => {
  if (op.action === "remove" && op.target !== undefined) return false;
  return !retired.has(serializePositionId(op.id));
};

export const attributesAt = (doc: Doc, offset: number): Attrs =>
  doc.marks.attrsAt(doc.store, offset);

// A mark's edge rule. Expanding (bold-like): start binds "after", end binds "before", so text
// typed at either edge joins the mark. Non-expanding: start binds "before", end binds "after",
// so both ends stay on the positions they were written over. The schema decides which a name
// gets (`Schema.markBias`), and the writers below bake it into the anchors once, at write time.
export interface MarkTypeConfig { readonly startBias: Bias; readonly endBias: Bias }

export const addMark = (
  doc: Positions, from: number, to: number, type: string, id: MarkOpId, value: unknown, path: Path | undefined,
  schema: Schema,
): MarkChange => addWith(doc, from, to, type, id, value, path, schema.markBias(type));

const addWith = (
  doc: Positions, from: number, to: number, type: string, id: MarkOpId, value: unknown, path: Path | undefined, c: MarkTypeConfig,
): MarkChange => {
  const start = anchorAt(doc, from, c.startBias);
  const end = anchorAt(doc, to, c.endBias);
  const markOp: MarkOp = value === undefined
    ? { id, type, action: "add", start, end }
    : { id, type, action: "add", start, end, value };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};

export const removeMark = (
  doc: Positions, from: number, to: number, type: string, id: MarkOpId, path: Path | undefined,
  schema: Schema,
): MarkChange => {
  const c = schema.markBias(type);
  const markOp: MarkOp = { id, type, action: "remove", start: anchorAt(doc, from, c.startBias), end: anchorAt(doc, to, c.endBias) };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};

// One attribute at one position, an island's or a block's marker, from its id alone: both anchors
// name it, which is what the fixed edge rule gives a mark over [off, off + 1). No document, no
// schema: it cannot land on a neighbour or spread. `undefined` clears.
export const setIslandAttr = (
  islandId: PositionId, name: string, value: unknown, id: MarkOpId, path?: Path,
): MarkChange => {
  const start: Anchor = { ref: islandId, bias: "before" };
  const end: Anchor = { ref: islandId, bias: "after" };
  const markOp: MarkOp = value === undefined
    ? { id, type: name, action: "remove", start, end }
    : { id, type: name, action: "add", start, end, value };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};

// Retire a specific prior op BY NAME. Reuses the target's exact anchors and type — a
// retirement that re-derived its own anchors from offsets could drift off the very op it means
// to retire, which is the hazard removeMark's schema-derived biases already invite (a
// retirement must hand-copy the add's anchors for exactly this reason). Takes no
// Doc on purpose: there is nothing to resolve, and nothing that can go stale.
export const retireMark = (target: MarkOp, id: MarkOpId, path?: Path): MarkChange => {
  const markOp: MarkOp = {
    id, type: target.type, action: "remove", start: target.start, end: target.end, target: target.id,
  };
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
  if (v && typeof v === "object" && "peer" in (v as object)) return v as PositionId;
  return undefined;
};

// `blockType` and `parent` are structural: every schema gives them the non-expanding rule, so
// these two writers take no schema and write that rule themselves.
const FIXED: MarkTypeConfig = { startBias: "before", endBias: "after" };

export const turnInto = (doc: Doc, markerId: PositionId, blockType: string, id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("turnInto: marker not found");
  return addWith(doc, off, off + 1, "blockType", id, blockType, path, FIXED);
};

export const indent = (doc: Doc, markerId: PositionId, parent: PositionId | "root", id: MarkOpId, path?: Path): MarkChange => {
  const off = offsetOf(doc, markerId);
  if (off === null) throw new RangeError("indent: marker not found");
  return addWith(doc, off, off + 1, "parent", id, parent, path, FIXED);
};
