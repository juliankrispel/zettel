// THE READING API. Keypress-reachable layers receive a `Reading`, not a `Doc`.
//
// `Reading` structurally lacks runs(), chunks() and markOps, and there is no path from a Reading
// back to the Doc it was made from. Within a layer holding one, an O(record) read is not a rule
// that might be broken -- it is a method that does not exist. That is ADR 022's "not an option
// the type system offers", delivered by the compiler rather than by a lint rule.
//
// ── THE NARROWING MUST SURVIVE THE RETURN VALUES ──────────────────────────────────────────────
//
// Every value returned here is PLAIN DATA: ids, offsets, strings, small frozen structs. Never an
// iterator, never a live reference to a store, doc or run, never an object with a `.store` three
// fields deep. ONE leaked reference restores the path back to Doc and the enforcement claim above
// quietly becomes false. The types are written to prove this; keep them that way.
//
// Cost class is part of each method's contract and is stated on each signature.
import type { Doc } from "./doc.js";
import type { PositionId } from "./ids.js";
import { serializePositionId } from "./ids.js";

// STRUCTURAL type only -- the marker run's own `markerType`, read straight off runsFrom.
// This is NOT the same fact as editor.ts's (effective, mark-resolved) `BlockSpan.type`:
// `turnInto` is a mark op by design and never touches a marker's structural type, so after
// any block conversion this field and the mark-space "effective type" permanently disagree.
// A caller that needs the effective type (e.g. row 3's task-list-item branch in
// input-rule-ops.ts) cannot get it from a Reading today -- that read does not exist on this
// interface yet; it arrives with the index (Task 7's blockInfo/effectiveType). Naming this
// field `structuralType` rather than `type` is the fix for the incident this interface's
// first caller caused (0803837, reverted): two different meanings sharing one name is what
// let a migration silently swap one read for the other.
export interface BlockSpan {
  readonly key: string;
  readonly structuralType: string;
  readonly text: string;
  readonly contentStart: number;
}

export interface BlockInfo {
  readonly markerId: PositionId;
  readonly off: number;
  readonly type: string;
  readonly parent: PositionId | "root";
}

export interface Reading {
  /**
   * The nearest STRICTLY PRECEDING block marker, for a CARET offset. O(log n), summary-guided.
   *
   * NEVER ask this about a marker's OWN offset: strictly-preceding means it answers with the
   * block BEFORE that marker. `blockInfo(markerId)` (Task 7) is that question's answer. This is
   * the real asymmetry on this interface and the one the BOUNDARY test in reading.test.ts pins.
   *
   * For a caret offset it agrees with `blockSpanAt` everywhere -- a block's contentStart is its
   * marker's offset + 1, so the two definitions coincide. That equivalence is measured and
   * pinned, not assumed.
   */
  blockAt(offset: number): PositionId | null;
  /** One block, by marker id. O(block length) -- arrives via runsFrom, never scans the record. */
  blockSpan(markerId: PositionId): BlockSpan | null;
  /**
   * The block a caret at `offset` sits in: the last block whose content starts AT OR BEFORE it.
   * O(log n) + O(block length). Equals `blockSpan(blockAt(offset))` -- pinned, see above.
   *
   * It is a method because row 3 (`input-rule-ops.ts`) demands exactly this shape, not because
   * it removes a hazard: the hazard this was originally justified by was refuted by measurement
   * before implementation began (see the spec's struck paragraph).
   */
  blockSpanAt(offset: number): BlockSpan | null;
}

const spanFrom = (doc: Doc, markerId: PositionId): BlockSpan | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null; // never seen -- offsetOf's ONLY null case (store.ts:22)
  // offsetOf is NOT a liveness test: for a DELETED id it returns a live collapse point, not
  // null (store.ts:22). A deleted marker has no block of its own -- test liveness explicitly
  // and bail here, before the runsFrom scan below has a chance to skip past the dead marker's
  // own run (via `if (r.deleted) continue`) and silently adopt the NEXT marker it meets.
  if (doc.store.isDeleted(markerId)) return null;
  let type: string | null = null;
  let text = "";
  for (const r of doc.store.runsFrom(markerId)) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (type !== null) break; // the NEXT marker ends this block
      type = r.markerType;
      continue;
    }
    if (type === null) return null; // arrived mid-run before our marker: not a block start
    if (r.kind === "text") text += r.text;
    // islands / inline-objects occupy an offset but contribute no text -- same rule as segment.ts
  }
  if (type === null) return null;
  return Object.freeze({ key: serializePositionId(markerId), structuralType: type, text, contentStart: off + 1 });
};

export const readingOf = (doc: Doc): Reading =>
  Object.freeze({
    blockAt: (offset: number) => doc.store.blockAt(offset),
    blockSpan: (markerId: PositionId) => spanFrom(doc, markerId),
    blockSpanAt: (offset: number) => {
      const markerId = doc.store.blockAt(offset);
      return markerId === null ? null : spanFrom(doc, markerId);
    },
  });
