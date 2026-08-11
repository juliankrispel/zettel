// WHICH BLOCKS CHANGED -- answered by lookup, never by diffing two projections.
//
// Scrubbing one tick APPLIES ONE TRANSACTION, and that transaction's ops already name the positions
// it minted, tombstoned and marked. So the changed blocks are the transaction's own FOOTPRINT,
// resolved to block markers through `Reading`. This is the same move the memoir makes -- the ids
// are still in the text, so it is a lookup -- and it is what makes per-block fading cheap enough to
// be the default.
//
// COST, STATED HONESTLY (fix round 1, Important-2/Minor-4): "bounded by the ops in the range, never
// by the record" is true of the WALK below, but not of the `Reading` it walks against. `readingOf`
// is memoized on the `doc.store` OBJECT (reading.ts's WeakMap), so repeat calls against the SAME
// doc are cheap -- but a scrubber advancing tick-to-tick hands this function a FRESH `doc.store`
// every time (each tick's doc is a new immutable value), so the memo misses every call and
// `recomputeIndex` pays O(record) once per tick regardless. Building the `Reading` LAZILY (below)
// does not fix that per-tick cost -- it only avoids paying it on the specific calls that never need
// a `Reading` at all: an empty transaction list, or a transaction whose every id is unresolvable
// (`offsetOf` returns null for all of them). Both are real, common, and free to skip.
//
// `offsetOf` returns null for an id this document version has NEVER SEEN -- it is not a liveness
// test, and a tombstoned id returns a live collapse point instead. That collapse point is precisely
// what a footprint wants (a deletion's footprint is where the text used to be), so a deleted id is
// KEPT. A null is skipped, because it names nothing in this version.
import { offsetOf, readingOf, type Doc, type PositionId, type Reading, type Transaction } from "@zettel/model";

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
//
// CROSS-PACKAGE FORMAT COUPLING (fix round 1, Important-2), not something this file can enforce:
// a later task selects rendered `[data-z]` DOM nodes using the keys minted HERE, and those nodes
// are stamped by `packages/view-dom/src/render.ts`'s `zid` -- a SEPARATE one-liner in a package
// `packages/marginalia` cannot depend on (marginalia is deliberately DOM-free). The two must stay
// byte-identical, and nothing structural ties them together: if either one-liner ever drifts (a
// separator change, a field reorder, anything), the fade silently targets zero elements -- a
// `querySelector` miss is not an error, so EVERY test in both packages stays green while the
// scrubber's fade animation simply never fires. There is no gate for this in either package; the
// consuming task that wires footprint keys to DOM nodes is expected to assert that a real key
// selects a real rendered node, closing the loop this file cannot close on its own.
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
// -- a fixture-hygiene hazard, not a defect in this walk. Pinned by the "mark-identity drop" test.
//
// ISLAND-PATH OPS (fix round 1, correction): a path-addressed op (`Splice.path` / `MarkChange.path`
// / `IslandChange.path`, `IslandStep = { islandId: PositionId, slotId: SlotId }`) carries its
// `islandId` as a plain field on the step, so this walk finds it exactly like any other id -- and
// `islandId` names the island run's own position in THIS (outer) doc, not a position inside the
// island's nested slot doc. So a path op's footprint resolves to the block CONTAINING the island --
// exactly the block a scrubber should fade for an edit inside it. Only ids nested INSIDE a slot's
// own `Doc.store` (the island's inner content) fail to resolve here, because a slot doc has its OWN
// separate position space and `offsetOf(outerDoc, innerId)` is correctly null for it -- and that
// loss costs nothing: the `islandId` on the path step already puts the containing block in the
// footprint. Pinned by the "island path" test below.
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
  // Built lazily -- see the header's COST note. An empty `txns` list, or a transaction whose every
  // id is unresolvable, never touches `readingOf` at all; every other call pays it exactly once,
  // no matter how many ids or ops end up asking `reading` for a block.
  let readingCache: Reading | undefined;
  const reading = (): Reading => (readingCache ??= readingOf(doc));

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
        // composition entirely instead of re-deriving its fix. Pinned by the "new marker" test,
        // whose mutation drill (this file's test file) proves the naive composition wrong.
        const info = reading().blockInfo(id);
        if (info !== null) { addBlock(info.markerId); continue; }

        // `id` is not itself a live block marker. `blockInfo` returns null for THREE distinct
        // reasons (reading.ts:546-555), and the caret fallback below is correct for two of them
        // and only a DOCUMENTED RESIDUAL for the third:
        //   1. an ordinary content position (text, island, inline-object) -- `blockAt` is exactly
        //      right here, no hazard.
        //   2. a marker that IS in this doc but is DELETED -- `blockAt` gives the nearest live
        //      marker at-or-before its former offset, which is precisely "where the text used to
        //      be" post-collapse: the surviving block the deleted one folded into.
        //   3. `entry === undefined`: a LIVE marker the index has no entry for (the null branch at
        //      reading.ts:549; reading.ts:55-61 and :514-515 name this same gap the FOLD-path
        //      causal-delivery residual -- reachable only when a doc is folded from a hint chain,
        //      never on a full recompute, because `recomputeIndex` -- the path this file's
        //      un-hinted `readingOf(doc)` always takes -- "indexes every marker run there is", so
        //      this branch is UNREACHABLE through THIS call site today). If that
        //      ever stops being true -- e.g. `footprintOf` starts passing a hint chain to
        //      `readingOf` -- branch 3 becomes reachable and `blockAt` performs, for a marker
        //      that IS live, the exact composition `blockInfo`'s own doc-comment forbids: it
        //      would report the block BEFORE that marker instead of the marker's own block. This
        //      residual is inherited from `Reading`'s contract, not something this file resolves.
        const markerId = reading().blockAt(offset);
        if (markerId === null) continue; // before the first block marker -- nothing to fade
        addBlock(markerId);
      }
    }
  }
  return keys;
};
