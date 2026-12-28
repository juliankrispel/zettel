import { anchorAt, positionCount, resolveAnchor, type Anchor, type Doc, type Path } from "@zettel/model";

/** A selection as doc offsets, from `lo` to `hi`: a caret when they are equal, and
 *  `backward` when it was made from its end. */
export interface Sel {
  /** The offset where it starts. */
  lo: number;
  /** The offset where it ends; `lo` for a caret. */
  hi: number;
  /** Set when it was made from its end. */
  backward?: boolean;
}

/** A durable anchor pair representing a selection across edits, remote merges, and undo/redo. */
export interface AnchorSel {
  readonly lo: Anchor;
  readonly hi: Anchor;
  readonly backward?: boolean;
}

/** The selection as offsets in the doc that holds it: the outer doc, with an empty
 *  `path`, or an island's slot, whose doc `path` names. */
export interface ActiveSelection {
  /** The offset where it starts. */
  readonly from: number;
  /** The offset where it ends; `from` for a caret. */
  readonly to: number;
  /** Set when it was made from its end. */
  readonly backward?: boolean;
  /** The slot whose doc holds it; empty for the outer doc. */
  readonly path: Path;
}

/** Clamps both ends of `s` into `[0, positionCount(doc)]`, preserving `backward`. */
export const clampSel = (doc: Doc, s: Sel): Sel => {
  const count = positionCount(doc);
  const lo = Math.max(0, Math.min(s.lo, count));
  const hi = Math.max(0, Math.min(s.hi, count));
  return s.backward === true ? { lo, hi, backward: true } : { lo, hi };
};

/** Converts an ephemeral offset selection `r` in `doc` into a durable `AnchorSel`.
 *  `lo` binds `"before"`, `hi` binds `"after"` for a real range or shares `lo` for a collapsed
 *  caret so a caret always re-resolves as a caret (and a doc-end caret follows peer appends). */
export const anchorsOf = (doc: Doc, r: Sel): AnchorSel => {
  const lo = anchorAt(doc, r.lo, "before");
  const hi = r.hi === r.lo ? lo : anchorAt(doc, r.hi, "after");
  return r.backward === true ? { lo, hi, backward: true } : { lo, hi };
};

/** Re-resolves a durable `AnchorSel` against `doc`. A selection offset is never 0 when the doc
 *  holds at least one position (offset 0 sits before the first block's marker). */
export const resolveAnchors = (doc: Doc, snap: AnchorSel): Sel => {
  const floor = Math.min(1, positionCount(doc));
  const at = (a: Anchor): number => Math.max(resolveAnchor(doc, a), floor);
  const a = at(snap.lo);
  const b = at(snap.hi);
  const resolved = a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
  return snap.backward === true ? { ...resolved, backward: true } : resolved;
};
