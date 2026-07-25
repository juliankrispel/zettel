import {
  arrayStore, marker, text, spliceAt, addMark, positionCount, serializePositionId, parsePositionId, offsetOf, tx,
  type Doc, type Allocator, type Transaction, type MarkChange, type MarkOp,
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
  for (const op of doc.markOps) if (GLOSS_MARK_TYPES.has(op.type) && op.action === "add" && String(op.value) === handle) return op;
  return undefined;
};

// Retract a gloss: ONE transaction = tombstone the island's single position (LWW liveness
// register, sets IslandRun.deleted/livenessId — same mechanism buildRetractThread uses) +
// remove the anchor `gloss`/`xrefgloss` mark, reusing the add op's EXACT `start`/`end`
// anchors. Necessary (unlike a comment thread) because the gloss's INLINE render on the
// published page comes from that mark via record.ts's `marksInRange`→`slipByHandle`, and
// `marksInRange` does NOT skip deleted islands — removing the mark (not just tombstoning the
// island) is what un-renders the gloss from the page. Signature mirrors comments.ts's
// buildRetractThread(doc, agent, alloc, thread).
export const buildRetractGloss = (full: Doc, agent: string, alloc: Allocator, handle: string): Transaction => {
  const islandId = parsePositionId(handle);
  const islandOffset = offsetOf(full, islandId);
  if (islandOffset === null) throw new Error(`retract-gloss: island not found: ${handle}`);
  const tombstone = spliceAt(full, islandOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!);

  const add = anchorAddOp(full, handle);
  if (!add) return tx({ origin: "retract-gloss", agent }, tombstone); // no anchor to remove (already gone)

  const markRemove: MarkChange = {
    op: "mark",
    markOp: { id: alloc.alloc(1)[0]!, type: add.type, action: "remove", start: add.start, end: add.end },
  };
  return tx({ origin: "retract-gloss", agent }, tombstone, markRemove);
};
