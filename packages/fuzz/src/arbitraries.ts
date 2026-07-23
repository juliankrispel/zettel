import fc from "fast-check";
import {
  pid, text, marker, doc, spliceAt, tx, positionCount, positionIdAt, offsetOf, addMark, removeMark,
  island, cellKey,
  turnInto, indent, apply, emptyHistory, commit, undo, createAllocator,
  type Doc, type Run, type Transaction, type Path, type PositionId,
} from "@zettel/model";
import { tableIsland, addRow, addColumn, removeRow, removeColumn } from "@zettel/test-islands";

// Build a base doc: alternating paragraph markers and short text, ids from agent "base".
// Filtered to be non-empty so every generated pair exercises the delete/anchor paths
// with real content (an empty base collapses del ranges and skips the anchor check).
export const arbBaseDoc: fc.Arbitrary<Doc> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 1, maxLength: 6 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return doc(...runs);
  })
  .filter((d) => positionCount(d) > 0);

const MARK_TYPES = ["bold", "link"] as const;

// Splice-or-mark op generator: yields either a splice transaction or a mark
// (add/remove) transaction. Mark ops use pid(agent, 100) as the mark-op id,
// distinct from splice-inserted position ids which use pid(agent, 0).
export const arbEditFor = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  const spliceArb = fc.record({
    at: fc.integer({ min: 0, max: n }),
    del: fc.integer({ min: 0, max: Math.min(3, n) }),
    ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n);
    const delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
    // livenessId: the acting agent + a fresh counter (namespaced away from content/mark ids).
    return tx({ origin: agent, agent }, spliceAt(base, offset, delCount, content, undefined, undefined, pid(agent, 900)));
  });
  const markArb = fc.record({
    from: fc.integer({ min: 0, max: n }),
    span: fc.integer({ min: 0, max: n }),
    type: fc.constantFrom(...MARK_TYPES),
    remove: fc.boolean(),
  }).map(({ from, span, type, remove }) => {
    const a = Math.min(from, n), b = Math.min(from + span, n);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const id = pid(agent, 100); // distinct from any splice-inserted position id
    const change = remove
      ? removeMark(base, lo, hi, type, id)
      : addMark(base, lo, hi, type, id, type === "link" ? "u" : true);
    return tx({ origin: agent, agent }, change);
  });
  return n === 0 ? spliceArb : fc.oneof(spliceArb, markArb);
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbEditFor(base, "a"), arbEditFor(base, "b"));

// A base doc holding one editable-slot island and one small table island.
export const arbIslandBase: fc.Arbitrary<Doc> = fc.constant(
  doc(
    island(pid("base", 0), "figure", {}, { body: doc(text(pid("bodybase", 0), "abcd")) }),
    // 3 rows x 3 cols so remove/add-after can target a MIDDLE anchor (the id-list divergence
    // shape the 1x2 base could never reach — see the Slice 5 final review).
    tableIsland(pid("base", 1), [pid("row", 0), pid("row", 1), pid("row", 2)], [pid("col", 0), pid("col", 1), pid("col", 2)], {
      [cellKey(pid("row", 0), pid("col", 0))]: doc(text(pid("cell", 0), "A")),
      [cellKey(pid("row", 1), pid("col", 1))]: doc(text(pid("cell", 1), "B")),
    }),
  ),
);

const arbSlotEdit = (agent: string): fc.Arbitrary<Transaction> =>
  fc.record({ at: fc.integer({ min: 0, max: 4 }), ins: fc.stringMatching(/^[A-Z]{1,2}$/) }).map(({ at, ins }) => {
    const bodyGuess = doc(text(pid("bodybase", 0), "abcd"));
    const path: Path = [{ islandId: pid("base", 0), slotId: "body" }];
    return tx({ origin: agent, agent }, { ...spliceAt(bodyGuess, Math.min(at, 4), 0, [text(pid(agent, 0), ins)]), path });
  });

const arbTableEdit = (agent: string): fc.Arbitrary<Transaction> =>
  fc.oneof(
    fc.constant(tx({ origin: agent, agent }, addRow(pid("base", 1), pid(agent, 50), pid("row", 0)))),
    fc.constant(tx({ origin: agent, agent }, addColumn(pid("base", 1), pid(agent, 51), pid("col", 0)))),
    fc.constant(tx({ origin: agent, agent }, removeColumn(pid("base", 1), pid("col", 1)))),
    fc.constant(tx({ origin: agent, agent }, removeRow(pid("base", 1), pid("row", 0)))),
  );

export const arbIslandPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(fc.oneof(arbSlotEdit("a"), arbTableEdit("a")), fc.oneof(arbSlotEdit("b"), arbTableEdit("b")));

// A base doc with a few markers whose parents are randomly wired (often weird: orphans,
// cycles, self-parents, or parents that violate containment) — the risk surface for
// projection's correction logic.
export const arbMarkerBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({
    type: fc.constantFrom("paragraph", "heading", "list", "list-item", "blockquote"),
    parentIdx: fc.integer({ min: -1, max: 3 }),
    orphan: fc.integer({ min: 0, max: 4 }), // ~20% -> a dangling-id parent (stresses orphaned-parent)
    t: fc.stringMatching(/^[a-z]{0,3}$/),
  }),
  { minLength: 1, maxLength: 4 },
).map((specs) => {
  const runs: Run[] = [];
  let c = 0;
  const markerIds: PositionId[] = specs.map((_, i) => pid("m", i));
  specs.forEach((s, i) => {
    const wired = s.parentIdx >= 0 && s.parentIdx < specs.length && s.parentIdx !== i ? markerIds[s.parentIdx] : undefined;
    // occasionally point at a non-existent marker so the orphaned-parent correction is exercised
    const parent = s.orphan === 0 ? pid("ghost", 99) : wired;
    runs.push(marker(markerIds[i]!, s.type, {}, parent));
    if (s.t) { runs.push(text(pid("t", c), s.t)); c += s.t.length; }
  });
  return doc(...runs);
});

// Concurrent turnInto/indent edits from one agent against `base`'s markers. `indent`
// targets are allowed to be the marker's own current index or any other marker (or
// "root"), so self-parenting and cross-cycles are reachable via indent, not just via
// the base's random wiring.
const arbBlockEdit = (agent: string, base: Doc): fc.Arbitrary<Transaction> => {
  const markerIds = [...base.store.runs()].filter((r) => r.kind === "marker").map((r) => (r as { id: PositionId }).id);
  if (markerIds.length === 0) return fc.constant(tx({ origin: agent, agent }, spliceAt(base, 0, 0, [text(pid(agent, 0), "Z")])));
  return fc.record({
    mi: fc.nat({ max: markerIds.length - 1 }),
    kind: fc.constantFrom("turn", "indent"),
    bt: fc.constantFrom("paragraph", "heading", "list-item"),
    pi: fc.integer({ min: -1, max: markerIds.length - 1 }),
  }).map(({ mi, kind, bt, pi }) => {
    const mid = markerIds[mi]!;
    const change = kind === "turn"
      ? turnInto(base, mid, bt, pid(agent, 20))
      : indent(base, mid, pi < 0 ? "root" : markerIds[pi]!, pid(agent, 21));
    return tx({ origin: agent, agent }, change);
  });
};

export const arbMarkerPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbBlockEdit("a", base), arbBlockEdit("b", base));

// A base built by interleaving inserts from >=3 agents so positions from different
// agents are adjacent in document order (the cross-agent re-anchor risk surface).
export const arbMultiAgentBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({ agent: fc.constantFrom("p", "q", "r"), ch: fc.stringMatching(/^[a-z]$/) }),
  { minLength: 1, maxLength: 8 },
).map((cells) => {
  const runs = cells.filter((c) => c.ch).map((c, i) => text(pid(c.agent, i), c.ch));
  return doc(...runs);
});

// Deletion-heavy edit: delete a range and/or insert after an arbitrary existing position.
const arbCrossEdit = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }), del: fc.integer({ min: 0, max: Math.min(4, n) }), ins: fc.stringMatching(/^[A-Z]{0,2}$/) })
    .map(({ at, del, ins }) => {
      const off = Math.min(at, n), delCount = Math.min(del, n - off);
      const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
      return tx({ origin: agent, agent }, spliceAt(base, off, delCount, content, undefined, undefined, pid(agent, 900)));
    });
};

export const arbCrossPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbCrossEdit(base, "s"), arbCrossEdit(base, "t"));

// Three agents each insert a distinct multi-char block at the SAME offset. Convergence alone
// only asserts all three orders agree; this is the shape that lets them agree on interleaved
// garbage ("HWeolrllod") — nonInterleaving in properties.ts asserts each block stays contiguous.
export const arbCoincidentInsertTriple = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }) }).map(({ at }) => {
    const off = Math.min(at, n);
    return [
      tx({ origin: "a", agent: "a" }, spliceAt(base, off, 0, [text(pid("a", 0), "AAA")])),
      tx({ origin: "b", agent: "b" }, spliceAt(base, off, 0, [text(pid("b", 0), "BBB")])),
      tx({ origin: "c", agent: "c" }, spliceAt(base, off, 0, [text(pid("c", 0), "CCC")])),
    ];
  });
};

// Forces the two id-list structural-concurrency shapes at highest divergence risk (ADR 006):
// (a) both agents add a row/column after the SAME existing anchor; (b) one agent deletes the
// anchor while the other concurrently inserts after that same (now possibly-dead) anchor.
export const arbTableStressPair = (_base: Doc): fc.Arbitrary<[Transaction, Transaction]> => {
  // Anchor at a MIDDLE element (row:1 / col:1) so the removed anchor has a survivor after it,
  // and insert ids use agent "zz" (sorts AFTER "row"/"col") so insertOrdered stops right after
  // the anchor rather than appending — the exact shape that diverged pre-id-list-tombstones.
  const rowAfter = fc.constantFrom(pid("row", 0), pid("row", 1), pid("row", 2));
  const colAfter = fc.constantFrom(pid("col", 0), pid("col", 1), pid("col", 2));
  return fc.oneof(
    rowAfter.map((after): [Transaction, Transaction] => [
      tx({ origin: "a", agent: "a" }, addRow(pid("base", 1), pid("zz", 60), after)),
      tx({ origin: "b", agent: "b" }, addRow(pid("base", 1), pid("zz", 70), after)),
    ]),
    colAfter.map((after): [Transaction, Transaction] => [
      tx({ origin: "a", agent: "a" }, addColumn(pid("base", 1), pid("zz", 61), after)),
      tx({ origin: "b", agent: "b" }, addColumn(pid("base", 1), pid("zz", 71), after)),
    ]),
    fc.constant<[Transaction, Transaction]>([ // remove MIDDLE row anchor + concurrent add-after-it
      tx({ origin: "a", agent: "a" }, removeRow(pid("base", 1), pid("row", 1))),
      tx({ origin: "b", agent: "b" }, addRow(pid("base", 1), pid("zz", 62), pid("row", 1))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // remove MIDDLE col anchor + concurrent add-after-it
      tx({ origin: "a", agent: "a" }, removeColumn(pid("base", 1), pid("col", 1))),
      tx({ origin: "b", agent: "b" }, addColumn(pid("base", 1), pid("zz", 63), pid("col", 1))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // two agents remove DIFFERENT rows -> dead-set order must converge
      tx({ origin: "a", agent: "a" }, removeRow(pid("base", 1), pid("row", 0))),
      tx({ origin: "b", agent: "b" }, removeRow(pid("base", 1), pid("row", 2))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // two agents remove DIFFERENT columns
      tx({ origin: "a", agent: "a" }, removeColumn(pid("base", 1), pid("col", 0))),
      tx({ origin: "b", agent: "b" }, removeColumn(pid("base", 1), pid("col", 2))),
    ]),
  );
};

// Undo/redo op family for the delivery survey: [localEdit, undo-counter-tx, remoteEdit].
// The undo tx is obtained the REAL way — commit `localEdit` to a throwaway History for
// agent "a", then call `undo` on the post-edit doc — so it carries whatever counter-ids /
// re-inserted content the actual undo engine produces (not a hand-rolled inverse). This is
// the shape where rawDeliver's dep-buffering on the undo tx's ids (it deletes localEdit's
// inserted ids and/or re-inserts deleted content after a captured anchor) can bite: raw
// delivery must buffer the undo tx until `localEdit`'s ids are present, while a concurrent
// remoteEdit from agent "b" is free to interleave anywhere causal order allows.
export const arbUndoTriple = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> =>
  fc.tuple(arbEditFor(base, "a"), arbEditFor(base, "b")).map(([localEdit, remoteEdit]) => {
    const afterLocal = apply(base, localEdit);
    const h = commit(emptyHistory("a"), localEdit, base);
    const alloc = createAllocator("a", 1_000_000);
    const { history: h2 } = undo(h, afterLocal, alloc);
    const undoEntry = h2.log[h2.log.length - 1]!; // the freshly-appended "undo" entry (or unchanged tail if a no-op)
    return [localEdit, undoEntry.tx, remoteEdit];
  });

// Revive family (Task 8): probes the liveness LWW register specifically — pidCompare is
// agent-first-then-counter, so a same-agent chain is exact (monotonic counters), but a
// cross-agent race is decided by AGENT NAME, not causal recency. Both required chains build
// the revive op the REAL way: commit a delete to a throwaway per-agent History, apply it,
// then `undo` — the appended entry's `.tx` is the actual engine-produced revive splice
// (same ids, LWW livenessId from the History's own allocator), exactly like `arbUndoTriple`.
//
// Agent names are drawn from both sides of the alphabet so the cross-agent chain exercises
// BOTH orderings of the asymmetry: a cross-agent delete whose agent name outranks the
// revive's agent (e.g. "z" over "a") as well as one that is outranked by it (e.g. "a" over
// "z") — the latter is the case where a causally-later delete could lose the LWW race to an
// earlier revive purely because of agent-name ordering.
const REVIVE_AGENT_PAIRS: readonly [string, string][] = [["a", "b"], ["b", "a"], ["a", "z"], ["z", "a"]];

// (a) SAME-AGENT delete -> revive -> delete: one agent deletes position p, undoes (reviving p
// in place via the real engine), then deletes p again. All three ops share one agent, so their
// (agent, counter) ids are monotonically increasing and pidCompare resolves the chain exactly
// regardless of delivery order — this is the control case (no cross-agent asymmetry possible).
export const arbSameAgentDeleteReviveDelete = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n - 1 }), agent: fc.constantFrom("a", "z") }).map(({ at, agent }) => {
    const targetId = positionIdAt(base, at);
    const t1 = tx({ origin: agent, agent }, spliceAt(base, at, 1, undefined, undefined, undefined, pid(agent, 900)));
    const afterT1 = apply(base, t1);
    const h = commit(emptyHistory(agent), t1, base);
    const alloc = createAllocator(agent, 1_000_000);
    const { history: h2 } = undo(h, afterT1, alloc);
    const t2 = h2.log[h2.log.length - 1]!.tx; // the real revive tx (same agent, higher counter)
    const afterT2 = apply(afterT1, t2);
    const off2 = offsetOf(afterT2, targetId)!; // targetId is live again post-revive
    const t3 = tx({ origin: agent, agent }, spliceAt(afterT2, off2, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
    return [t1, t2, t3];
  });
};

// (b) CROSS-AGENT causally-later delete: agent A deletes p, undoes (revives p, real engine),
// then a DIFFERENT agent B deletes p, built against the post-revive doc — so B's delete
// observes the revived state and is causally LATER than the revive. `causalOrders` still
// treats A and B as freely interleavable (it only preserves PER-agent order), so the survey
// exercises delivery orders that nominally place B's delete before A's revive too; `rawDeliver`
// buffers strictly on id PRESENCE (not liveness), so B's delete is never actually blocked by
// A's revive — this is exactly the shape where the register's order-freeness (or lack of it)
// gets tested for real.
export const arbCrossAgentReviveThenDelete = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n - 1 }), pair: fc.constantFrom(...REVIVE_AGENT_PAIRS) }).map(({ at, pair }) => {
    const [reviveAgent, deleteAgent] = pair;
    const targetId = positionIdAt(base, at);
    const t1 = tx({ origin: reviveAgent, agent: reviveAgent }, spliceAt(base, at, 1, undefined, undefined, undefined, pid(reviveAgent, 900)));
    const afterT1 = apply(base, t1);
    const h = commit(emptyHistory(reviveAgent), t1, base);
    const alloc = createAllocator(reviveAgent, 1_000_000);
    const { history: h2 } = undo(h, afterT1, alloc);
    const t2 = h2.log[h2.log.length - 1]!.tx; // the real revive tx (agent A)
    const afterT2 = apply(afterT1, t2);
    const off2 = offsetOf(afterT2, targetId)!;
    // DIFFERENT agent, causally later (built against the post-revive doc).
    const t3 = tx({ origin: deleteAgent, agent: deleteAgent }, spliceAt(afterT2, off2, 1, undefined, undefined, undefined, pid(deleteAgent, 900)));
    return [t1, t2, t3];
  });
};
