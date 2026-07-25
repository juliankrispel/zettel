import {
  arrayStore, marker, text, spliceAt, addMark, positionCount, serializePositionId, tx,
  type Doc, type Allocator, type Transaction,
} from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";

// RECORD-LEVEL gloss creation (Finding 1): the gloss island lives in the marginalia/gloss
// region, which no single block's sub-doc contains, so this is built against the FULL doc —
// never dispatched into a region editor. Mirrors comments.ts's buildComment: one atomic
// transaction, island spliced in FIRST, then a handle-valued mark over the commented range.
const GLOSS_MARK = "gloss";
const GLOSS_BLOCK = "paragraph";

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
