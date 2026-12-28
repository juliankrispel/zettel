import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text } from "./fixtures.js";
import type { Doc } from "./doc.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, tx } from "./transaction.js";
import { attributesAt, setIslandAttr } from "./marks.js";
import { emptyHistory, commit, topUnitToUndo, topUnitToRedo } from "./history.js";
import { addMark, undo, redo } from "@zettel/test-islands/bound";
import type { EntryKind, HistoryEntry } from "./history.js";

// Hand-built entry for pure net-derivation tests: topUnitToUndo/topUnitToRedo are pure
// functions of `log`, so scenarios that hinge on log-derived undone/redone state are
// constructed directly rather than by driving undo()/redo().
const mkEntry = (over: { kind: EntryKind; unitId: string; targetUnit?: string }): HistoryEntry => {
  const base: Doc = doc();
  const t = tx({ origin: "a", peer: "a" }, spliceAt(base, 0, 0, [text(pid("a", 0), "x")]));
  return Object.freeze({
    tx: t,
    base,
    undoGroup: undefined,
    kind: over.kind,
    unitId: over.unitId,
    targetUnit: over.targetUnit,
  });
};

// NOTE on `treeStr`: history.test.ts lives inside @zettel/model, the package under test, so
// (per the SAME constraint documented in mark-invert.test.ts) it cannot import
// @zettel/projection's `project()` without creating a real circular workspace dependency
// (projection already depends on model) — verified: adding @zettel/projection as a
// devDependency of @zettel/model produces a pnpm "cyclic workspace dependencies" warning AND
// breaks `tsc -b`. Every fixture below is plain text (no markers/blocks), so `materialize`
// has identical discriminating power to a projected-tree comparison for these cases.
const treeStr = (d: Doc): string => materialize(d);

test("commit -> undo restores the pre-edit reading; redo re-applies", () => {
  let d: Doc = doc(text(pid("base", 0), "ac"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;
  const t = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 0, [text(pid("a", 2), "b")]));
  d = apply(d, t); h = commit(h, t, before);
  expect(materialize(d)).toBe("abc");
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(treeStr(d)).toBe(treeStr(before)); // reading restored...
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abc");
});

test("coalesced-group exactness: one undo pops the whole burst as a unit", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;

  const t1 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, spliceAt(d, 1, 0, [text(pid("a", 1), "b")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  const t3 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, spliceAt(d, 2, 0, [text(pid("a", 2), "c")]));
  const base3 = d; d = apply(d, t3); h = commit(h, t3, base3);
  expect(materialize(d)).toBe("abc");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(treeStr(d)).toBe(treeStr(before)); // all three popped as one unit
});

test("coalesced-group exactness is non-vacuous: distinct groups undo only the last", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a", undoGroup: "g1" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "g2" }, spliceAt(d, 1, 0, [text(pid("a", 1), "b")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  const t3 = tx({ origin: "a", peer: "a", undoGroup: "g3" }, spliceAt(d, 2, 0, [text(pid("a", 2), "c")]));
  const base3 = d; d = apply(d, t3); h = commit(h, t3, base3);
  expect(materialize(d)).toBe("abc");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ab"); // only the last (distinct-group) entry undone
});

test("group-undo composes in REVERSE order: composing forward would leave a stale value visible", () => {
  // Both marks are WITHIN the group: e1 sets align="left" over the SUPERSET span [0,4);
  // e2 sets align="center" over the SUBSET span [1,3), so base2 (e2's own base) shows
  // "left" at [1,3) (from e1) — NOT undefined. Per the base-diff invert (diffMarks,
  // mark-invert.ts), inverting e2 against its own (correct) base therefore RE-ASSERTS
  // "left" at [1,3) with a fresh id (not a bare remove), while inverting e1 emits a
  // REMOVE over the full [0,4) span with a fresh id allocated from the SAME allocator.
  //
  // Composing in the SPEC'S order — reverse: e2's inverse allocated first (lower fresh
  // counter), e1's inverse allocated second (higher fresh counter) — makes e1's full-span
  // REMOVE outrank e2's re-assertion everywhere, correctly erasing align entirely (back to
  // `before`, which predates the whole group).
  //
  // Composing FORWARD (e1 first, e2 second) flips which fresh id is higher: e2's
  // re-assertion of "left" at [1,3) would then outrank e1's remove there, and "left" would
  // incorrectly survive the group-undo at [1,3) — a concrete, observable divergence from
  // `before`. This is a genuine RED case for "forgot to reverse", not a vacuous assertion.
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d;

  const t1 = tx({ origin: "a", peer: "a", undoGroup: "g" }, addMark(d, 0, 4, "align", pid("a", 10), "left"));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "g" }, addMark(d, 1, 3, "align", pid("a", 20), "center"));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  expect(attributesAt(d, 1)["align"]).toBe("center");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(attributesAt(d, 0)["align"]).toBeUndefined();
  expect(attributesAt(d, 1)["align"]).toBeUndefined(); // would be "left" under forward composition
  expect(attributesAt(d, 2)["align"]).toBeUndefined();
  expect(attributesAt(d, 3)["align"]).toBeUndefined();
  expect(treeStr(d)).toBe(treeStr(before));
});

test("group-undo shares ONE allocator across entries: no counter-op id collisions", () => {
  // The invariant: `undo` passes ONE shared `alloc` (the
  // caller-supplied session Allocator) into every entry's `invert` call in the group.
  // Minting a FRESH allocator per entry instead — even each seeded from the same starting
  // counter — would hand out IDENTICAL ids to two different same-peer mark-inversions in
  // the same group: a real, silent correctness hazard (the LWW winner between them becomes
  // an id-comparison tie / iteration-order artifact, not a deterministic outcome). Assert
  // directly on the produced undo transaction's ops: every mark op's id is pairwise distinct.
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a", undoGroup: "g" }, addMark(d, 0, 2, "bold", pid("a", 10), true));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "g" }, addMark(d, 1, 4, "bold", pid("a", 20), true));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  const undoEntry = h.log[h.log.length - 1]!; // the appended undo entry (redoable stack retired)
  const markIds = undoEntry.tx.ops.filter((o) => o.op === "mark").map((o) => `${o.markOp.id.peer}:${o.markOp.id.counter}`);
  expect(markIds.length).toBeGreaterThan(0); // sanity: this scenario does allocate fresh ids
  expect(new Set(markIds).size).toBe(markIds.length); // no collisions
});

test("remote-delete-then-undo: no resurrection, no throw", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 0), "X")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  expect(materialize(d)).toBe("X");

  // A remote peer deletes the "X" I just inserted.
  const remoteDelete = tx({ origin: "remote", peer: "remote" }, spliceAt(d, 0, 1, undefined, undefined, undefined, pid("remote", 900)));
  d = apply(d, remoteDelete);
  expect(materialize(d)).toBe("");

  const before = d;
  expect(() => {
    ({ doc: d, history: h } = undo(h, d, alloc, 0));
  }).not.toThrow();
  expect(materialize(d)).toBe(""); // no resurrection
  expect(treeStr(d)).toBe(treeStr(before));
});

test("redo-after-remote: deterministic, no throw", () => {
  let d: Doc = doc(text(pid("base", 0), "ac"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 0, [text(pid("a", 2), "b")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  expect(materialize(d)).toBe("abc");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ac");

  // A remote edit lands on the doc in between the undo and the redo.
  const remoteInsert = tx({ origin: "remote", peer: "remote" }, spliceAt(d, 2, 0, [text(pid("remote", 3), "Z")]));
  d = apply(d, remoteInsert);
  expect(materialize(d)).toBe("acZ");

  expect(() => {
    ({ doc: d, history: h } = redo(h, d, alloc, 0));
  }).not.toThrow();
  // Deterministic and well-formed: the redo-reinserted content and the remote edit both
  // present, order determined by the anchors involved — assert sanity, not exact ordering.
  expect(materialize(d).length).toBe(4);
  expect([...materialize(d)].sort().join("")).toBe([..."abcZ"].sort().join(""));
});

// Undo of a delete REVIVES the deleted ids in
// place rather than re-inserting a lookalike copy under fresh ids.
//
// A PRIOR version of this test bolded exactly the deleted range ("bc" bolded, offsets
// 1..3, then offsets 1..3 deleted). That does NOT discriminate revive from the old
// buggy re-insert: addMark's default bias anchors bold's start/end to the boundary ids
// JUST OUTSIDE the marked range (start binds `after` -> positionIdAt(from-1), end binds
// `before` -> positionIdAt(to)) — so when the bolded range equals the deleted range,
// both anchor ids ('a' and 'd') sit OUTSIDE the deleted span and are never touched by
// the delete under either implementation. Worse, the old bug did not mint fresh ids: it
// re-inserted the deleted content via `sliceOnePosition`, which reuses the ORIGINAL
// ids — an id-DUPLICATION bug, not an id-freshness bug.
//
// This version bolds "c" alone (offsets 2..3), one position INSIDE the deleted range
// ("bc", offsets 1..3). Per addMark's bias rules, the start anchor binds `after` ->
// positionIdAt(doc, from-1) = positionIdAt(doc, 1) = the id of 'b' — an id that the
// delete tombstones and the undo revives. `resolveAnchor` must therefore re-resolve a
// truly revived id, not an untouched neighbor.
//
// Even so, EMPIRICALLY (verified by reverting to the pre-fix `invertSplice`), the mark
// VALUE still resolves identically under both implementations for this single local
// delete->undo: `offsetOf`/`isDeleted` scan the full run array and return the FIRST
// match, and the old bug's re-insertion always lands immediately adjacent to the
// tombstone it duplicates (same `after` anchor the tombstone already sits behind) — so
// "first array match" coincides with "true revival position" here, and the mark value
// resolves correctly under BOTH implementations. So the assertions below keep the
// mark-value check (it's still a real correctness property worth pinning), but the
// GENUINE discriminator is id-uniqueness: `store.fullLength()` (live + tombstones)
// must be UNCHANGED by a delete->undo round trip, because revive flips an existing
// atom's liveness bit in place and mints no new atoms. The old bug instead inserted a
// FRESH duplicate copy of "bc" (new live atoms carrying the SAME ids as the untouched
// dead originals) ON TOP of the still-present tombstones, growing full-space size by 2.
// That growth — not a bolded-text mismatch — is what this test pins.
test("payoff (pin e): bold survives delete-then-undo — marks anchored to a revived id restore exactly, and no duplicate ids are created", () => {
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  // Bold "c" alone (offset 2..3). Start anchor binds `after` -> positionIdAt(doc, 1) =
  // id of 'b', which lies INSIDE the soon-to-be-deleted "bc" span (offsets 1..3).
  const markTx = tx({ origin: "a", peer: "a" }, addMark(d, 2, 3, "bold", pid("a", 10), true));
  const base1 = d; d = apply(d, markTx); h = commit(h, markTx, base1);
  expect(attributesAt(d, 0)["bold"]).toBeUndefined();
  expect(attributesAt(d, 1)["bold"]).toBeUndefined();
  expect(attributesAt(d, 2)["bold"]).toBe(true);
  expect(attributesAt(d, 3)["bold"]).toBeUndefined();

  const preDelete = d; // only "c" is bold — the state undo must exactly restore

  // Delete "bc" (offsets 1..3) — this tombstones the id the bold's start anchor is
  // bound to. Same-peer livenessId so the undo's revive — seeded from the same
  // peer's allocator per the max+1 guarantee — is certain to outrank it.
  const delTx = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 2, undefined, undefined, undefined, pid("a", 900)));
  const base2 = d; d = apply(d, delTx); h = commit(h, delTx, base2);
  expect(materialize(d)).toBe("ad");

  // Undo the delete: "bc" REVIVES (not re-inserts) in place, so the bold mark's start
  // anchor — bound to 'b's ORIGINAL id, which is now a revived (not fresh) atom —
  // resolves back to the correct offset with no extra work.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abcd");
  expect(attributesAt(d, 0)["bold"]).toBeUndefined();
  expect(attributesAt(d, 1)["bold"]).toBeUndefined();
  expect(attributesAt(d, 2)["bold"]).toBe(true);
  expect(attributesAt(d, 3)["bold"]).toBeUndefined();

  // Bit-identical to pre-delete over EVERY offset (full attribute map, not just "bold").
  for (let i = 0; i < 4; i++) expect(attributesAt(d, i)).toEqual(attributesAt(preDelete, i));
  expect(materialize(d)).toBe(materialize(preDelete));

  // THE DISCRIMINATOR: full-space size (live + tombstones) is unchanged by the
  // delete->undo round trip. Revive flips the SAME 2 atoms' liveness bit back; it
  // mints no new atoms, so fullLength returns to exactly what it was pre-delete. The
  // old buggy invertSplice instead re-inserted a fresh, id-duplicating copy of "bc" —
  // 2 brand-new live atoms coexisting with the 2 still-present (never-revived) dead
  // originals — which would grow fullLength by 2 relative to preDelete.
  expect(d.store.fullLength()).toBe(preDelete.store.fullLength());
});

// REGRESSION: redo of an undone DELETION must re-delete.
// invertSplice must be total over ALL three splice shapes — insert, deleteIds AND
// reviveIds. Undo of a delete produces a REVIVE tx (deleteIds:[], reviveIds:[b]);
// redo re-inverts that stored revive via the SAME `invert`. If invertSplice ignores
// reviveIds, the inverse of that revive is an empty splice → redo is a silent no-op
// (b stays revived). The livenessId chain must strictly increase (L0<L1<L2) so each
// step's LWW write outranks the prior, same-peer monotonic.
test("redo of an undone deletion re-deletes (invertSplice total over reviveIds)", () => {
  let d: Doc = doc(text(pid("base", 0), "abc"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  // Delete "b" (offset 1). Same-peer livenessId well below the `alloc` passed to
  // undo/redo below (seeded at 1_000_000) so every undo/redo revive/delete outranks it.
  const delTx = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("a", 900)));
  const base1 = d; d = apply(d, delTx); h = commit(h, delTx, base1);
  expect(materialize(d)).toBe("ac");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abc"); // revive — correct even pre-fix

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ac"); // BUG pre-fix: was "abc" (redo was a no-op)
});

// REGRESSION: redo of an undone REPLACE (delete+insert in ONE splice). The undo tx
// carries BOTH deleteIds (of the inserted "X") AND reviveIds (of the deleted "b").
// Its inverse must delete "b" AND revive "X". If invertSplice drops reviveIds it
// re-inserts "X" but fails to re-delete "b" → "aXbc" instead of "aXc".
test("redo of an undone replace reapplies both halves (delete + insert)", () => {
  let d: Doc = doc(text(pid("base", 0), "abc"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  // Replace "b" with "X": delete offset 1, insert "X" after 'a'.
  const repTx = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 1, [text(pid("a", 3), "X")], undefined, undefined, pid("a", 900)));
  const base1 = d; d = apply(d, repTx); h = commit(h, repTx, base1);
  expect(materialize(d)).toBe("aXc");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abc"); // X removed, b revived

  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("aXc"); // BUG pre-fix: was "aXbc" (delete half dropped)
});

// An attribute written on an island this doc does not hold changes nothing visible. Its entry
// is undone like any other (no throw), and the next undo reaches the edit below it.
test("undo of an attribute on an island the doc does not hold does not throw, and the edit below is next", () => {
  let d: Doc = doc(text(pid("base", 0), "ac"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 0, [text(pid("a", 2), "b")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  expect(materialize(d)).toBe("abc");

  const t2 = tx({ origin: "a", peer: "a" }, setIslandAttr(pid("island", 0), "flag", true, pid("a", 3)));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  expect(materialize(d)).toBe("abc");

  const h2 = h;
  expect(() => {
    ({ doc: d, history: h } = undo(h, d, alloc, 0));
  }).not.toThrow();
  expect(h).not.toBe(h2); // the entry was undone, not refused
  expect(materialize(d)).toBe("abc");
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(treeStr(d)).toBe("ac"); // the edit below
});

test("an island attribute joins the unit of its undoGroup", () => {
  let d: Doc = doc(text(pid("base", 0), "ac"));
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, spliceAt(d, 1, 0, [text(pid("a", 2), "b")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, spliceAt(d, 3, 0, [text(pid("a", 3), "d")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  const t3 = tx({ origin: "a", peer: "a", undoGroup: "burst" }, setIslandAttr(pid("island", 0), "flag", true, pid("a", 4)));
  const base3 = d; d = apply(d, t3); h = commit(h, t3, base3);
  expect(materialize(d)).toBe("abcd");

  expect(topUnitToUndo(h.log).length).toBe(3);
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ac"); // one undo, the whole burst
});

test("tail eviction preserves redo of the head", () => {
  let d: Doc = doc();
  let h = emptyHistory("a", { maxDepth: 2 });
  const alloc = createAllocator("a", 1_000_000);

  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 0, [text(pid("a", 1), "b")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  const t3 = tx({ origin: "a", peer: "a" }, spliceAt(d, 2, 0, [text(pid("a", 2), "c")]));
  const base3 = d; d = apply(d, t3); h = commit(h, t3, base3);
  expect(materialize(d)).toBe("abc");
  expect(h.log.length).toBe(2); // oldest (t1) evicted; only t2, t3 remain

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ab"); // c undone
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abc"); // redo of the (non-evicted) head still works
});

test("undo of nothing / redo of nothing are no-ops", () => {
  const d: Doc = doc(text(pid("base", 0), "ac"));
  const h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);

  const u = undo(h, d, alloc, 0);
  expect(u.doc).toBe(d);
  expect(u.history).toBe(h);

  const r = redo(h, d, alloc, 0);
  expect(r.doc).toBe(d);
  expect(r.history).toBe(h);
});

// --- Log-derived frontier (net-derivation) ----------------------------------------------

test("topUnitToUndo picks the most-recent LIVE edit unit (net-derived), skipping past undone units", () => {
  const e1 = mkEntry({ kind: "edit", unitId: "u1" });
  const e2 = mkEntry({ kind: "edit", unitId: "u2" });
  const e3 = mkEntry({ kind: "edit", unitId: "u3" });
  const undo1 = mkEntry({ kind: "undo", unitId: "undo-1", targetUnit: "u3" });

  // After one undo (of u3): u2 is the next live unit — NOT the undo entry itself.
  let log: HistoryEntry[] = [e1, e2, e3, undo1];
  expect(topUnitToUndo(log)).toEqual([e2]);

  // After a second undo (of u2): u1 is the next live unit.
  const undo2 = mkEntry({ kind: "undo", unitId: "undo-2", targetUnit: "u2" });
  log = [...log, undo2];
  expect(topUnitToUndo(log)).toEqual([e1]);

  // After a redo (of u2): u2 is live again and is the most-recent live unit.
  const redo1 = mkEntry({ kind: "redo", unitId: "redo-1", targetUnit: "u2" });
  log = [...log, redo1];
  expect(topUnitToUndo(log)).toEqual([e2]);
});

test("topUnitToRedo returns the most-recently-undone unit plus its undo entry", () => {
  const e1 = mkEntry({ kind: "edit", unitId: "u1" });
  const e2 = mkEntry({ kind: "edit", unitId: "u2" });
  const e3 = mkEntry({ kind: "edit", unitId: "u3" });
  const undo1 = mkEntry({ kind: "undo", unitId: "undo-1", targetUnit: "u3" });

  let log: HistoryEntry[] = [e1, e2, e3, undo1];
  expect(topUnitToRedo(log)).toEqual({ unit: [e3], undoEntry: undo1 });

  const undo2 = mkEntry({ kind: "undo", unitId: "undo-2", targetUnit: "u2" });
  log = [...log, undo2];
  expect(topUnitToRedo(log)).toEqual({ unit: [e2], undoEntry: undo2 });
});

test("topUnitToRedo returns null once nothing is undone", () => {
  const e1 = mkEntry({ kind: "edit", unitId: "u1" });
  expect(topUnitToRedo([e1])).toBeNull();
  expect(topUnitToRedo([])).toBeNull();
});

test("topUnitToRedo returns null once a fresh edit follows the undo (pin 2: redo cleared by new edit)", () => {
  const e1 = mkEntry({ kind: "edit", unitId: "u1" });
  const undo1 = mkEntry({ kind: "undo", unitId: "undo-1", targetUnit: "u1" });
  const e2 = mkEntry({ kind: "edit", unitId: "u2" });
  const log: HistoryEntry[] = [e1, undo1, e2];
  expect(topUnitToRedo(log)).toBeNull();
});

test("topUnitToUndo groups contiguous same-unitId edits into one unit", () => {
  const g1 = mkEntry({ kind: "edit", unitId: "burst" });
  const g2 = mkEntry({ kind: "edit", unitId: "burst" });
  const other = mkEntry({ kind: "edit", unitId: "unit-x" });

  expect(topUnitToUndo([g1, g2])).toEqual([g1, g2]);
  expect(topUnitToUndo([g1, g2, other])).toEqual([other]);
  expect(topUnitToUndo([other, g1, g2])).toEqual([g1, g2]);
});

// --- Multi-level undo/redo walk + reconcile-over-live ------------------------------

test("multi-level: undo,undo walks back through BOTH edits (no toggle); redo,redo restores both", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const before = d; // "" (base)

  // E1 and E2 are DISTINCT units (no undoGroup -> synthetic unit-<n>).
  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);
  const afterE1 = d; // "a"
  const t2 = tx({ origin: "a", peer: "a" }, spliceAt(d, 1, 0, [text(pid("a", 1), "b")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  expect(materialize(d)).toBe("ab");

  // undo #1 -> E2 undone; doc reads after E1.
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(treeStr(d)).toBe(treeStr(afterE1));
  expect(materialize(d)).toBe("a");

  // undo #2 -> E1 ALSO undone (walk back), NOT E2 redone (the old toggle bug).
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(treeStr(d)).toBe(treeStr(before));
  expect(materialize(d)).toBe("");

  // redo #1 -> E1 restored; doc reads after E1.
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("a");

  // redo #2 -> E2 restored; doc reads "ab".
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(materialize(d)).toBe("ab");
});

test("fresh edit after an undo clears redo (pin 2): undo, commit, redo is a no-op", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; d = apply(d, t1); h = commit(h, t1, base1);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("");

  // A fresh edit lands after the undo -> the undone unit is no longer at the redo frontier.
  const t2 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 1), "Z")]));
  const base2 = d; d = apply(d, t2); h = commit(h, t2, base2);
  expect(materialize(d)).toBe("Z");

  // redo is a deterministic no-op: doc AND history are returned unchanged (===).
  const before = d;
  const beforeH = h;
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(d).toBe(before);
  expect(h).toBe(beforeH);
  expect(materialize(d)).toBe("Z");
});

test("commit stamps unitId: the undoGroup when defined, else a fresh synthetic unit-<n>", () => {
  let d: Doc = doc();
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000);
  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(d, 0, 0, [text(pid("a", 0), "a")]));
  const base1 = d; h = commit(h, t1, base1);
  const t2 = tx({ origin: "a", peer: "a", undoGroup: "g" }, spliceAt(d, 0, 0, [text(pid("a", 1), "b")]));
  h = commit(h, t2, d);

  expect(h.log[0]!.unitId).not.toBe("g");
  expect(h.log[1]!.unitId).toBe("g");
  expect(h.log[0]!.unitId).not.toBe(h.log[1]!.unitId);
});

test("eviction never splits a contiguous undoGroup in half", () => {
  let d: Doc = doc();
  let h = emptyHistory("a", { maxDepth: 4 });
  const alloc = createAllocator("a", 1_000_000);
  const add = (ch: string, c: number, undoGroup?: string) => {
    const before = d;
    const t = tx({ origin: "a", peer: "a", ...(undoGroup ? { undoGroup } : {}) }, spliceAt(d, materialize(d).length, 0, [text(pid("a", c), ch)]));
    d = apply(d, t);
    h = commit(h, t, before);
  };

  // 3-entry group "g1" ("abc"), then 2 singletons ("d", "e") -> length 5 > maxDepth 4.
  add("a", 0, "g1");
  add("b", 1, "g1");
  add("c", 2, "g1");
  add("d", 3);
  add("e", 4);
  expect(materialize(d)).toBe("abcde");

  // "g1" must be evicted whole rather than leaving a partial tail ["b","c"] behind.
  expect(h.log.some((e) => e.unitId === "g1")).toBe(false);
  expect(h.log).toHaveLength(2);

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abcd");
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe("abc");
  // Nothing further to undo (no half-undone "g1").
  const beforeNoop = h;
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(h).toBe(beforeNoop);
  expect(materialize(d)).toBe("abc");
});

test("an active single undoGroup longer than maxDepth stays intact until superseded", () => {
  let d: Doc = doc();
  let h = emptyHistory("a", { maxDepth: 3 });
  const alloc = createAllocator("a", 1_000_000);
  for (let i = 0; i < 5; i++) {
    const before = d;
    const t = tx({ origin: "a", peer: "a", undoGroup: "big" }, spliceAt(d, i, 0, [text(pid("a", i), String(i))]));
    d = apply(d, t);
    h = commit(h, t, before);
  }
  expect(h.log).toHaveLength(5);
  expect(h.log.every((e) => e.unitId === "big")).toBe(true);

  // Undoing pops the whole active burst atomically.
  const u = undo(h, d, alloc, 0);
  expect(materialize(u.doc)).toBe("");

  // Once a fresh unit supersedes it, "big" is evicted whole.
  const before = d;
  const next = tx({ origin: "a", peer: "a" }, spliceAt(d, 5, 0, [text(pid("a", 5), "X")]));
  d = apply(d, next);
  h = commit(h, next, before);
  expect(h.log.some((e) => e.unitId === "big")).toBe(false);
  expect(h.log).toHaveLength(1);
});

test("repeated undo/redo stays bounded by maxDepth without losing undo depth", () => {
  let d: Doc = doc();
  let h = emptyHistory("a", { maxDepth: 3 });
  const alloc = createAllocator("a", 1_000_000);
  for (let i = 0; i < 3; i++) {
    const before = d;
    const t = tx({ origin: "a", peer: "a" }, spliceAt(d, i, 0, [text(pid("a", i), String(i))]));
    d = apply(d, t);
    h = commit(h, t, before);
  }
  expect(materialize(d)).toBe("012");

  // Repeatedly undo all 3 and redo all 3: log stays bounded AND all 3 units stay reachable.
  for (let cycle = 0; cycle < 20; cycle++) {
    for (let k = 0; k < 3; k++) {
      ({ doc: d, history: h } = undo(h, d, alloc, 0));
      expect(h.log.length).toBeLessThanOrEqual(h.maxDepth * 2 + 1);
    }
    expect(materialize(d)).toBe("");
    for (let k = 0; k < 3; k++) {
      ({ doc: d, history: h } = redo(h, d, alloc, 0));
      expect(h.log.length).toBeLessThanOrEqual(h.maxDepth * 2 + 1);
    }
    expect(materialize(d)).toBe("012");
  }
});
