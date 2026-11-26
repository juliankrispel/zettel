import type { PositionId, Stamp } from "./ids.js";
import type { Anchor } from "./anchor.js";
import { pidCompare, serializePositionId, stampCompare } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import { anchorAt, resolveAnchor, type Bias } from "./anchor.js";
import { offsetOf } from "./doc.js";
import type { Doc } from "./doc.js";
import type { MarkChange } from "./ops.js";
import type { Path } from "./islands.js";

// A stamp: the writing transaction's clock rides on the id (absent at 0), so the winner picks
// compare clock first, name second. Identity (`pidEquals`, `serializePositionId`) ignores it.
export type MarkOpId = Stamp;
export type MarkAction = "add" | "remove";
export interface MarkOp {
  readonly id: MarkOpId;
  readonly type: string;
  readonly action: MarkAction;
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: unknown;
  // ADR 019 — retirement by name. Present ⇒ this remove RETIRES the op it names and does not
  // compete in the (type, start, end) key. Absent ⇒ legacy key-form: an LWW competitor within
  // the key, semantics frozen exactly as they were. Both forms are readable forever.
  readonly target?: MarkOpId;
}

// The grow-only retired set (ADR 019 §2): membership is order-free, commutative and idempotent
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

// The SAME fold as retiredSet, ONE pass over `ops`, kept alongside it because a caller that
// needs both should never pay for two walks of doc.markOps to get them: this map's keyset IS
// retiredSet's set (both collect every id-form remove's target), so a caller can derive the set
// from `retirerMap(ops).keys()` instead of calling retiredSet separately. The VALUE is the
// pidCompare-max retiring op per target, kept for display (ruling 3: pidCompare selects whose
// name PRINTS as the retirer, never whether the retirement itself lands -- that's retiredSet's
// membership test, which is order-free and needs no comparison at all).
export const retirerMap = (ops: readonly MarkOp[]): ReadonlyMap<string, MarkOp> => {
  const out = new Map<string, MarkOp>();
  for (const op of ops) {
    if (op.action !== "remove" || op.target === undefined) continue;
    const key = serializePositionId(op.target);
    const cur = out.get(key);
    if (cur === undefined || pidCompare(op.id, cur.id) > 0) out.set(key, op);
  }
  return out;
};

// The single rule every reader in the repo folds through — model, projection, record.ts and
// comment layout alike. An op is a live claim iff it is not itself an id-form remove (those are
// retirements, never claims) and no remove has named it. Keeping this in ONE place is what
// makes ADR 019's "every reader updates together" requirement reviewable.
export const isLiveClaim = (op: MarkOp, retired: ReadonlySet<string>): boolean => {
  if (op.action === "remove" && op.target !== undefined) return false;
  return !retired.has(serializePositionId(op.id));
};

/** One live claim with its anchors already turned into offsets, for a doc that is not changing. */
interface ResolvedClaim { readonly op: MarkOp; readonly start: number; readonly end: number }

// ── THE MEMO ───────────────────────────────────────────────────────────────────────────────────
//
// ONE RESOLUTION PER DOC, NOT ONE PER CALL. `attributesAt` used to re-resolve every mark in the
// document on every call, and its callers ask it once per block: `blockSpans`
// (tools/zettel-cli/src/reading.ts) reads a block's effective parent that way, so reading a
// 157-block record carrying 209 marks cost ~65,600 `resolveAnchor` calls -- two nested loops with
// the position lookup on the inside, O(blocks x marks), degrading as a document gains comments.
// Measured on `meki` 2026-09-01: 72ms of a 120ms keystroke, and 70.8ms -> 1.4ms once hoisted,
// answers byte-identical.
//
// Keyed on the `(store, markOps)` PAIR by identity, exactly as `tools/zettel-cli/src/reading.ts`
// keys `readingsMemo` and for the same reason: every op returns a new `{store, markOps}` object,
// so a doc that has changed is never the doc that was cached. BOTH halves are load-bearing here.
// The store alone is not enough -- `mark --set` changes the mark log with no splice at all, and
// this is the function that reads it. `markOps` alone is not enough either: an anchor resolves
// through the store, so a splice moves these offsets while the mark log stands still.
//
// A WeakMap rather than a sized cache: entries die with the docs that own them, so probe docs
// cost nothing and there is no capacity number to tune.
const resolvedMarksMemo = new WeakMap<object, {
  readonly markOps: readonly MarkOp[];
  readonly claims: readonly ResolvedClaim[];
}>();

const resolvedClaims = (doc: Doc): readonly ResolvedClaim[] => {
  const cached = resolvedMarksMemo.get(doc.store);
  if (cached !== undefined && cached.markOps === doc.markOps) return cached.claims;
  const retired = retiredSet(doc.markOps);
  const claims: ResolvedClaim[] = [];
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue; // ADR 019: retired by name, or a retirement itself
    claims.push({ op, start: resolveAnchor(doc, op.start), end: resolveAnchor(doc, op.end) });
  }
  resolvedMarksMemo.set(doc.store, { markOps: doc.markOps, claims });
  return claims;
};

export const attributesAt = (doc: Doc, offset: number): Attrs => {
  const winner = new Map<string, MarkOp>();
  for (const { op, start, end } of resolvedClaims(doc)) {
    if (offset < start || offset >= end) continue; // half-open [start, end)
    const cur = winner.get(op.type);
    if (cur === undefined || stampCompare(op.id, cur.id) > 0) winner.set(op.type, op);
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
  code: { startBias: "before", endBias: "after" },
  blockType: { startBias: "before", endBias: "after" },
  parent: { startBias: "before", endBias: "after" },
  checked: { startBias: "before", endBias: "after" },
  start: { startBias: "before", endBias: "after" },
  // A REFERENCE, not a style: like `link`/`parent`/`start`, this mark's value is meaningless if
  // its anchor drifts onto a neighbour. Under DEFAULT_MARK_CONFIG's expanding bias, a [off,
  // off+1) mark on a marker whose block is EMPTY resolves its end anchor to "doc-end" (there is
  // no live position at off+1 yet), so the claim's live range silently GROWS to swallow whatever
  // gets appended next -- a later, unrelated reply's marker included. Non-expanding pins both
  // ends to the marker's own position: start.ref and end.ref both resolve to the marker's own
  // id (verified 2026-08-20, reply-branches slice Task 2 fix round), matching the spec's own
  // language ("in-reply-to" names ONE reply, never a range that can pick up a second by accident).
  "in-reply-to": { startBias: "before", endBias: "after" },
  // A PROPOSAL'S SPAN (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3.1): the
  // marks say WHERE a suggestion paints; the decision acts on named ids. Non-expanding so a
  // human typing at either edge does not grow the painted span.
  "suggest-insert": { startBias: "before", endBias: "after" },
  "suggest-delete": { startBias: "before", endBias: "after" },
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

// ADR 019: retire a specific prior op BY NAME. Reuses the target's exact anchors and type — a
// retirement that re-derived its own anchors from offsets could drift off the very op it means
// to retire, which is the hazard removeMark's configFor() biases already invite (see
// buildRetractThread, which hand-copied the add's anchors for exactly this reason). Takes no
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

// Island retirement: anchors are provenance, not machinery — no reader resolves them (spec §1.3);
// the span, when present, is the retired thread's anchor span.
export const ISLAND_RETIRE = "island-retire";

export const retireIsland = (islandId: PositionId, opId: MarkOpId, span?: { start: Anchor; end: Anchor }): MarkChange => {
  const start = span?.start ?? { ref: "doc-start" as const, bias: "after" as const };
  const end = span?.end ?? { ref: "doc-start" as const, bias: "after" as const };
  const markOp: MarkOp = {
    id: opId,
    type: ISLAND_RETIRE,
    action: "remove",
    start,
    end,
    target: islandId,
  };
  return { op: "mark" as const, markOp };
};

// Single-target convenience over the same fold `retirerMap` performs -- kept for callers (Task
// 5's own gate) that only ever want one target's retirer and would rather not carry a Map around.
// One fold either way; this one just throws its other entries away.
export const retirerOf = (ops: readonly MarkOp[], targetKey: string): MarkOp | undefined =>
  retirerMap(ops).get(targetKey);
