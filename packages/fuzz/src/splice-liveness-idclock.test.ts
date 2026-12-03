import { test, expect } from "vitest";
import {
  doc, marker, text, pid, apply, materialize, isDeleted, offsetOf, spliceAt, tx,
  createAllocator, emptyHistory, commit,
  type Doc, type History, type Splice,
} from "@zettel/model";
import { undo, redo } from "@zettel/test-islands/bound";

// The splice analog of packages/model/src/history.idclock.test.ts: ONE shared allocator for
// edits AND undo/redo (the unified id clock, Task 1's fix), this time exercised against
// spliceAt's liveness LWW register (packages/model/src/ops.ts's spliceRuns) instead of marks.
// Model-level only (import from @zettel/model directly) — no jsdom, no projection.

const D = () => doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));

test("delete -> undo -> re-delete (fresh id): the re-delete out-ranks the undo's revive, atom is dead", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D();
  let h: History = emptyHistory("user");
  const targetId = pid("base", 2); // the 'e' in "hello" (offset 2)

  const b1 = d;
  const t1 = tx({ origin: "user", peer: "user" }, spliceAt(d, 2, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(isDeleted(d, targetId)).toBe(true);
  expect(materialize(d)).toBe(" hllo");

  ({ doc: d, history: h } = undo(h, d, alloc, 0)); // revives the 'e' (real engine, shared alloc)
  expect(isDeleted(d, targetId)).toBe(false);
  expect(materialize(d)).toBe(" hello");

  // re-delete the SAME atom with a fresh, higher-ranking id (the pre-Task-1 hazard: an
  // undo/redo-minted correction from a high, disjoint seed could never be out-ranked by this).
  const off = offsetOf(d, targetId)!; // live again post-revive, so offset-addressing works
  const b2 = d;
  const t2 = tx({ origin: "user", peer: "user" }, spliceAt(d, off, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
  d = apply(d, t2); h = commit(h, t2, b2);
  expect(isDeleted(d, targetId), "re-delete after undo must win").toBe(true);
  expect(materialize(d)).toBe(" hllo");
});

test("delete -> undo -> redo -> re-delete (fresh id): liveness reflects the LATEST op (dead)", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D();
  let h: History = emptyHistory("user");
  const targetId = pid("base", 2); // the 'e' in "hello"

  const b1 = d;
  const t1 = tx({ origin: "user", peer: "user" }, spliceAt(d, 2, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(isDeleted(d, targetId)).toBe(true);

  ({ doc: d, history: h } = undo(h, d, alloc, 0)); // revive
  expect(isDeleted(d, targetId)).toBe(false);

  ({ doc: d, history: h } = redo(h, d, alloc, 0)); // re-delete via the real engine (fresh id, still shared alloc)
  expect(isDeleted(d, targetId)).toBe(true);
  expect(materialize(d)).toBe(" hllo");

  // A genuinely NEW delete of the same (already-dead) atom, addressed by id directly (not by
  // offset, since it is not live) — an even fresher id than the redo's. Built as a raw Splice
  // op (bypassing spliceAt, which only resolves live offsets) because an id-tracked anchor
  // targeting a since-deleted atom is exactly the shape a real client's undo/redo stack can
  // produce. The unified id clock (one alloc for edits AND undo/redo) guarantees this new id
  // strictly out-ranks every prior op that touched this atom, so liveness stays dead.
  const b3 = d;
  const redeleteOp: Splice = { op: "splice", deleteIds: [targetId], livenessId: alloc.alloc(1)[0]! };
  const t3 = tx({ origin: "user", peer: "user" }, redeleteOp);
  d = apply(d, t3); h = commit(h, t3, b3);
  expect(isDeleted(d, targetId), "the latest op (a fresh re-delete) must decide liveness").toBe(true);
  expect(materialize(d)).toBe(" hllo");
});

test("full undo returns to base: delete -> undo restores original content and liveness", () => {
  const alloc = createAllocator("user", 1);
  const base: Doc = D();
  let d: Doc = base;
  let h: History = emptyHistory("user");
  const targetId = pid("base", 2); // the 'e' in "hello"

  const b1 = d;
  const t1 = tx({ origin: "user", peer: "user" }, spliceAt(d, 2, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(materialize(d)).toBe(" hllo");

  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(isDeleted(d, targetId)).toBe(false);
  expect(materialize(d)).toBe(materialize(base));

  // Further undo calls are deterministic no-ops once the frontier is empty (no wrap-around).
  const stateBefore = d, hBefore = h;
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(materialize(d)).toBe(materialize(stateBefore));
  expect(h).toBe(hBefore);
});
