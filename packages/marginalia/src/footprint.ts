// WHICH BLOCKS CHANGED -- answered by lookup, never by diffing two projections.
//
// Scrubbing one tick APPLIES ONE TRANSACTION, and that transaction's ops already name the positions
// it minted, tombstoned and marked. So the changed blocks are the transaction's own FOOTPRINT,
// resolved to block markers through `Reading`. This is the same move the memoir makes -- the ids
// are still in the text, so it is a lookup -- and it is what makes per-block fading cheap enough to
// be the default. Cost is bounded by the OPS IN THE RANGE, never by the record.
//
// `offsetOf` returns null for an id this document version has NEVER SEEN -- it is not a liveness
// test, and a tombstoned id returns a live collapse point instead. That collapse point is precisely
// what a footprint wants (a deletion's footprint is where the text used to be), so a deleted id is
// KEPT. A null is skipped, because it names nothing in this version.
import { offsetOf, readingOf, type Doc, type PositionId, type Transaction } from "@zettel/model";

/**
 * When the footprint covers at least this FRACTION of the document's blocks, the caller should fade
 * the whole surface instead: at that scale "everything changed" is the accurate message, not a
 * shortcut. A fraction rather than a count, so it means the same thing in a short note and a long
 * spec.
 */
export const FADE_THRESHOLD = 0.6;

// The `agent:counter` block-marker key. NOT `serializePositionId` (@zettel/model/ids.ts): that
// serializer's wire format is `${counter}.${base64url(agent)}` -- a different, denser encoding
// meant for tokens that travel over the network and must round-trip through `parsePositionId`.
// There is also no exported `blockLinkKey` anywhere in the tree to reuse; the `agent:counter` shape
// used here is the one every other reader of a block-marker id already writes locally as its own
// one-liner -- `zid` in view-dom/render.ts, `pidKey` in island-table and island-comment, `key` in
// model/ops.ts, sumtree.ts, rebase.ts and projection/segment.ts, and this package's own
// reply-render.ts. Matching that convention, not inventing a new one.
const blockKey = (id: PositionId): string => `${id.agent}:${id.counter}`;

// Every PositionId an op names, whatever the op's shape. Read STRUCTURALLY rather than through the
// Op union: a transaction arriving off the wire is untrusted input, and an unrecognized shape must
// contribute nothing to a fade rather than throw. A fade that crashes the reading is worse than a
// fade that misses a block.
//
// This walk also picks up ids that are NOT document positions at all -- a `MarkOp`'s own `id` (its
// operation identity) and its `target` (the id of the mark op a retirement names, ADR 019) are both
// PositionId-SHAPED, because op identities and document positions share one allocator per agent
// (`createAllocator`, ids.ts), but they are never written into `doc.store` as a position. That is
// harmless here, not by luck: `offsetOf` below returns null for exactly those ids (the store never
// saw them as positions), and `footprintOf` already treats null as "skip" for the unrelated reason
// stated above. The one way this protection breaks is a HAND-WRITTEN fixture that reuses a position
// id as an op id (bypassing the allocator, which never repeats a counter for two different things)
// -- a fixture-hygiene hazard, not a defect in this walk.
const idsOf = (op: unknown): PositionId[] => {
  const out: PositionId[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) visit(x); return; }
    if (typeof v !== "object" || v === null) return;
    const rec = v as Record<string, unknown>;
    if (typeof rec["agent"] === "string" && typeof rec["counter"] === "number") {
      out.push({ agent: rec["agent"], counter: rec["counter"] });
      return;
    }
    for (const x of Object.values(rec)) visit(x);
  };
  visit(op);
  return out;
};

export const footprintOf = (doc: Doc, txns: readonly Transaction[]): readonly string[] => {
  const reading = readingOf(doc);
  const keys: string[] = [];
  const seen = new Set<string>();
  const addBlock = (markerId: PositionId): void => {
    const key = blockKey(markerId);
    if (seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };
  for (const txn of txns) {
    for (const op of txn.ops) {
      for (const id of idsOf(op)) {
        const offset = offsetOf(doc, id);
        if (offset === null) continue; // never seen in this document version -- not "deleted"

        // `blockInfo` answers "what is THIS marker's own block" directly, and it is the ONLY
        // correct door when `id` is itself a live block marker (a freshly minted paragraph, or
        // one an op otherwise names by its marker id). `reading.ts` states the hazard by name:
        // never compose `blockAt(offsetOf(markerId))` for that question -- `blockAt` is a CARET
        // lookup (nearest STRICTLY PRECEDING marker), so on a marker's own offset it returns the
        // block BEFORE it, not the block it starts. Trying `blockInfo` first sidesteps that
        // composition entirely instead of re-deriving its fix.
        const info = reading.blockInfo(id);
        if (info !== null) { addBlock(info.markerId); continue; }

        // `id` is not itself a live block marker: an ordinary content position (text, island,
        // inline-object), or a marker that IS in this doc but is deleted (`blockInfo` returns
        // null for a dead marker too -- reading.ts's own liveness gate). Either way, the caret
        // reading is the right one: the nearest live block marker at-or-before this offset is
        // the block that now owns this location. For a deleted block marker's own former offset,
        // that is exactly "where the text used to be" post-collapse -- the surviving block the
        // deleted one folded into.
        const markerId = reading.blockAt(offset);
        if (markerId === null) continue; // before the first block marker -- nothing to fade
        addBlock(markerId);
      }
    }
  }
  return keys;
};
