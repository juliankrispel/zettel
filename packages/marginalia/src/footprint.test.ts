import { test, expect } from "vitest";
import { footprintOf, FADE_THRESHOLD } from "./footprint.js";
import { doc, marker, text, pid, tx, spliceAt, applyOp, type Doc, type IslandRun } from "@zettel/model";

// Two paragraphs, so a one-block change is distinguishable from a two-block one.
const twoBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "second"),
);

// Three paragraphs, with a real middle block whose content a splice can interrupt -- needed by the
// "new marker" test below, which must have somewhere to split.
const threeBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "middle"),
  marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "third"),
);

test("a transaction touching one block yields exactly that block's key", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  expect(footprintOf(d, [t])).toEqual(["seed:0"]);
});

test("a transaction touching two blocks yields both keys, without duplicates", () => {
  const d = twoBlocks();
  // spliceAt returns a single Splice op, not an array -- the brief's test snippet spread it
  // (`...spliceAt(...)`), which is a TypeError (Splice has no Symbol.iterator). tx already takes
  // `...ops`, so passing the two op values directly is both correct and simpler.
  const t = tx({ origin: "insert", agent: "peer" },
    spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]),
    spliceAt(d, 9, 0, [text(pid("peer", 2), "Y")]));
  // Fix round 1, minor 5: pin the exact keys AND their order, not just count + dedup -- a
  // toEqual on the full array already proves both of the weaker properties this replaces.
  expect(footprintOf(d, [t])).toEqual(["seed:0", "seed:10"]);
});

test("the union across several transactions is deduplicated", () => {
  const d = twoBlocks();
  const t1 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  const t2 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 3, 0, [text(pid("peer", 2), "Y")]));
  expect(footprintOf(d, [t1, t2])).toEqual(["seed:0"]);
});

test("an empty transaction list has an empty footprint", () => {
  expect(footprintOf(twoBlocks(), [])).toEqual([]);
});

// Fix round 1, Important-1(a): the `blockInfo`-first branch (footprint.ts) is the correction that
// makes this task right, and it was previously untested -- every committed test up to this point
// only ever resolved TEXT-position ids, which the brief's naive `blockSpanAt(offsetOf(id))` handles
// identically to `blockInfo`-first. Only an id that is ITSELF a live block marker distinguishes the
// two. This test resolves against the AFTER doc (`applyOp`, not the base `d`) because the marker's
// own id does not exist as a position until the insert has actually landed -- `footprintOf(d, ...)`
// against the pre-txn doc cannot see it at all (offsetOf returns null, correctly skipped, but then
// there is nothing left to prove).
test("a marker minted by the transaction fades its own new block, not the block it split from", () => {
  const d = threeBlocks();
  // A bare marker, no trailing text run: if the new marker's own text also carried a resolvable id,
  // that text id would independently rediscover the new block via the ordinary caret path and mask
  // a regression in the blockInfo-first branch. The marker alone is the ONLY witness.
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 10, 0, [marker(pid("peer", 1), "paragraph")]));
  const after = applyOp(d, t.ops[0]!);
  // "seed:10" comes from the anchor (already-existing, in the block being split); "peer:1" is the
  // new marker resolving to ITSELF. Under the brief's naive composition, `blockAt` of the new
  // marker's own offset returns the PRECEDING block ("seed:10" again, deduped away) -- the mutation
  // drill below proves exactly that this test then goes RED, missing "peer:1" entirely.
  expect(footprintOf(after, [t])).toEqual(["seed:10", "peer:1"]);
});

// Fix round 1, Important-1(b): a splice that deletes a block marker outright (as opposed to
// deleting the text inside a block). Resolved against the AFTER doc, because only there is the
// marker actually dead -- `blockInfo` needs to see the liveness gate trip to fall back to the caret
// reading at all; against the BEFORE doc the marker is still live and would resolve to itself.
test("deleting a block marker fades the block its content folded into", () => {
  const d = twoBlocks();
  const t = tx({ origin: "delete", agent: "peer" },
    spliceAt(d, 6, 1, undefined, undefined, undefined, pid("peer", 100)));
  const after = applyOp(d, t.ops[0]!);
  // "seed:10" no longer starts a block once deleted; its former content collapses into "seed:0",
  // the block it folded into -- "where the text used to be" in the brief's own words.
  expect(footprintOf(after, [t])).toEqual(["seed:0"]);
});

// Fix round 1, Important-1(c): committing the mark-identity-drop probe that was scratchpad-only in
// the first pass. A MarkOp's own `id` (its operation identity) and `target` (ADR 019 retirement --
// names another mark op, not a position) are both PositionId-shaped but neither is a document
// position; only the anchors (`start.ref` / `end.ref`) are real. This pins that the footprint
// contains ONLY the anchored block, not a phantom entry from the op's own identity.
test("a mark op's own identity never leaks into the footprint -- only its anchored block does", () => {
  const d = twoBlocks();
  const t = tx({ origin: "mark", agent: "peer" }, {
    op: "mark" as const,
    markOp: {
      id: pid("peer", 999), // op identity -- not a document position
      type: "bold",
      action: "remove" as const,
      target: pid("peer", 998), // ADR 019 retirement target -- also not a document position
      start: { ref: pid("seed", 11), bias: "before" as const },
      end: { ref: pid("seed", 16), bias: "after" as const },
    },
  });
  expect(footprintOf(d, [t])).toEqual(["seed:10"]);
});

// Fix round 1, correction: the report for the first pass claimed a path-addressed island op
// produces NO footprint key. That was wrong -- `IslandStep.islandId` is a real position in the
// OUTER doc (the island run's own position, not anything inside its nested slot doc), so `idsOf`
// finds it on the op's `path` field like any other id, and it resolves to the block containing the
// island. This pins the actual (correct) behaviour.
test("a path-addressed op inside an island fades the block containing the island", () => {
  const withIsland: Doc = doc(
    marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),
    marker(pid("seed", 10), "paragraph"),
    { kind: "island", id: pid("seed", 11), islandType: "test", props: {}, slots: {} } satisfies IslandRun,
    marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "third"),
  );
  const t = tx({ origin: "island", agent: "peer" }, {
    op: "splice" as const,
    deleteIds: [],
    insert: { after: "doc-start" as const, content: [text(pid("peer", 1), "X")] },
    path: [{ islandId: pid("seed", 11), slotId: "body" }],
  });
  expect(footprintOf(withIsland, [t])).toEqual(["seed:10"]);
});

test("FADE_THRESHOLD is a fraction of the visible blocks, not a magic count", () => {
  expect(FADE_THRESHOLD).toBeGreaterThan(0);
  expect(FADE_THRESHOLD).toBeLessThanOrEqual(1);
});
