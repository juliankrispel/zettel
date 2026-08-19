import {
  arrayStore, marker, text, spliceAt, addMark, retireMark, retiredSet, isLiveClaim, positionCount, serializePositionId, parsePositionId, offsetOf, tx,
  type Doc, type Allocator, type Transaction, type MarkChange, type MarkOp, type PositionId,
} from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";

// RECORD-LEVEL gloss creation (Finding 1): the gloss island lives in the marginalia/gloss
// region, which no single block's sub-doc contains, so this is built against the FULL doc —
// never dispatched into a region editor. Mirrors comments.ts's buildComment: one atomic
// transaction, island spliced in FIRST, then a handle-valued mark over the commented range.
const GLOSS_MARK = "gloss";
const GLOSS_BLOCK = "paragraph";
// mirrors packages/marginalia/src/annotations.ts's own local GLOSS_MARK_TYPES (and
// tools/homepage/src/record.ts's GLOSS_TYPES) — a gloss's anchor mark is either the plain
// `gloss` type this file mints, or `xrefgloss` (a cross-reference variant read elsewhere).
const GLOSS_MARK_TYPES = new Set(["gloss", "xrefgloss"]);

const glossBody = (alloc: Allocator, slip: string): Doc => ({
  store: arrayStore([
    marker(alloc.alloc(1)[0]!, GLOSS_BLOCK),
    ...(slip.length > 0 ? [text(alloc.alloc(slip.length)[0]!, slip)] : []),
  ]),
  markOps: [],
  unplaced: new Map(),
});

// Build the ONE transaction that files a gloss over [from, to): a fresh `gloss` island
// (body = the slip text) appended at doc end, then the anchoring `gloss` mark over the
// selection, valued with the island's ADR-014 handle. Returns the handle for callers that
// need to look the gloss back up (e.g. to append replies later).
export const buildGloss = (
  full: Doc, agent: string, alloc: Allocator, from: number, to: number, slip: string,
): { txn: Transaction; handle: string } => {
  const islandId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(islandId);
  const island = glossIsland(islandId, glossBody(alloc, slip), "gloss");

  const insert = spliceAt(full, positionCount(full), 0, [island]); // append island at doc end
  const mark = addMark(full, from, to, GLOSS_MARK, alloc.alloc(1)[0]!, handle);
  return { txn: tx({ origin: "gloss", agent }, insert, mark), handle };
};

// The winning `gloss`/`xrefgloss` add op anchoring `handle` (mirrors comments.ts's
// anchorAddOp, generalized to the two gloss mark types).
const anchorAddOp = (doc: Doc, handle: string): MarkOp | undefined => {
  // ADR 019: skip already-retired claims — same clause as comments.ts's twin of this function.
  const retired = retiredSet(doc.markOps);
  for (const op of doc.markOps) {
    if (GLOSS_MARK_TYPES.has(op.type) && op.action === "add" && String(op.value) === handle && isLiveClaim(op, retired)) return op;
  }
  return undefined;
};

// Retract a gloss: ONE transaction = tombstone the island's single position (LWW liveness
// register, sets IslandRun.deleted/livenessId — same mechanism buildRetractThread uses) +
// RETIRE the anchor `gloss`/`xrefgloss` mark by name (ADR 019; `retireMark` reuses the add op's
// exact anchors and type, which is what this did by hand). Retiring the mark matters MORE here
// than for a comment thread, and for a reason the ADR's agent-rank argument does not cover: the
// gloss's INLINE render on the published page comes from that mark via record.ts's
// `marksInRange`→`slipByHandle`, and `marksInRange` does NOT skip deleted islands — retiring
// the mark, not merely tombstoning the island, is what un-renders the gloss from the page.
// Signature mirrors comments.ts's buildRetractThread(doc, agent, alloc, thread).
export const buildRetractGloss = (full: Doc, agent: string, alloc: Allocator, handle: string): Transaction => {
  const islandId = parsePositionId(handle);
  const islandOffset = offsetOf(full, islandId);
  if (islandOffset === null) throw new Error(`retract-gloss: island not found: ${handle}`);
  const tombstone = spliceAt(full, islandOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!);

  const add = anchorAddOp(full, handle);
  if (!add) return tx({ origin: "retract-gloss", agent }, tombstone); // no anchor to remove (already gone)

  const markRemove: MarkChange = retireMark(add, alloc.alloc(1)[0]!);
  return tx({ origin: "retract-gloss", agent }, tombstone, markRemove);
};

// The gloss island's `body` slot, resolved by island id (mirrors comments.ts's private
// `bodyDocOf`, keyed on a thread id there / a gloss island id here). Throws rather than
// silently editing nothing — a stale/foreign handle is a caller bug, not a no-op.
const bodyDocOf = (full: Doc, islandId: PositionId): Doc => {
  for (const r of full.store.runs()) {
    if (r.kind === "island" && r.id.agent === islandId.agent && r.id.counter === islandId.counter) {
      const body = r.slots["body"];
      if (!body) throw new Error(`edit-gloss-body: island has no body slot: ${serializePositionId(islandId)}`);
      return body;
    }
  }
  throw new Error(`edit-gloss-body: island not found: ${serializePositionId(islandId)}`);
};

// Path B (Task 2.4 spike): replace a gloss's body text wholesale via a path-scoped splice on
// the island's `body` slot — the SLOT-PATH mirror of comments.ts's buildReplyRich/
// buildRetractReply, but simpler (a gloss body is a single block, no per-reply boundaries).
// `glossBody`'s shape is [marker(paragraph), ...text?] (see above) — offset 0 is the block
// marker (not editable), so the replaceable span is [1, positionCount(body)) i.e. every LIVE
// position after the marker. One splice: delete the old span (if any), insert `newText` (if
// non-empty) — both independent of each other's length, so this also handles "" <-> non-"".
export const buildEditGlossBody = (
  full: Doc, agent: string, alloc: Allocator, handle: string, newText: string,
): Transaction => {
  const islandId = parsePositionId(handle);
  const body = bodyDocOf(full, islandId);
  const path = [{ islandId, slotId: "body" }];
  const oldLen = positionCount(body) - 1; // live text length after the block marker
  const content = newText.length > 0 ? [text(alloc.alloc(newText.length)[0]!, newText)] : [];
  const splice = spliceAt(body, 1, oldLen, content, undefined, path, alloc.alloc(1)[0]!);
  return tx({ origin: "gloss-edit", agent }, splice);
};
