// Collaborative-undo convergence gates (ADR 017, mount-transaction-seam, Task 5, pins 1-3):
// per-user undo must stay convergent when a remote (peer or same-agent-other-session)
// transaction interleaves with local edits. `MountHandle.applyExternal` is exercised at the
// DOM layer in packages/view-dom/src/mount.applyExternal.test.ts; THIS file pins the same
// contract at the model layer, driving `History` + `apply`/`undo`/`redo` directly and
// simulating "remote arrival" the way the brief spells out: apply the remote txn's ops onto
// the local doc, then `alloc.observe` every id it carries -- exactly what `applyExternal`
// does (packages/view-dom/src/mount.ts's `applyExternal`/`idsInOp`), just without the DOM.
//
// See docs/decisions/017-mount-transaction-seam.md and
// docs/superpowers/specs/2026-07-24-mount-transaction-seam-design.md (Gates, pins 1-3).
import { test, expect } from "vitest";
import {
  doc, text, pid, apply, tx, addMark, attributesAt, createAllocator, emptyHistory, commit, undo,
  pidCompare, type Doc, type Transaction, type MarkChange, type Allocator, type PositionId, type Op,
} from "./index.js";

// Model-level mirror of mount.ts's `idsInOp` (ADR 017 Pin 1), scoped to the splice/mark ops
// these gates use (no islands here -- the DOM-layer test file above already covers the
// island-payload-id cases). Every PositionId an op directly carries: a splice's
// deleteIds/reviveIds/livenessId + its inserted content's ids, or a mark's own id.
const idsInOp = (op: Op): PositionId[] => {
  const ids: PositionId[] = [];
  if (op.op === "splice") {
    ids.push(...op.deleteIds);
    if (op.reviveIds) ids.push(...op.reviveIds);
    if (op.livenessId) ids.push(op.livenessId);
    if (op.insert) for (const r of op.insert.content) {
      if (r.kind === "text") for (let i = 0; i < r.text.length; i++) ids.push(pid(r.startId.agent, r.startId.counter + i));
      else ids.push(r.id);
    }
  } else if (op.op === "mark") {
    ids.push(op.markOp.id);
  }
  return ids;
};

// Model-level mirror of `MountHandle.applyExternal` (minus the DOM re-render/selection
// concerns, which belong to the view-dom layer): apply the txn's ops, then advance the
// allocator's own high-water past every id it carries. This is the ONE thing a later local
// `undo`'s dominance guarantee (Pin 1) depends on -- an external txn that skipped this step
// would be the "bypass could silently mean forget" bug ADR 017 calls out.
const applyExternalSim = (d: Doc, alloc: Allocator, t: Transaction): Doc => {
  const d2 = apply(d, t);
  for (const op of t.ops) for (const id of idsInOp(op)) alloc.observe(id);
  return d2;
};

// --- Pin 1 — clock dominance -----------------------------------------------------------

test("PIN 1 (clock dominance): a local mark edit, then a same-agent remote applyExternal, then local undo -- the undo's counter-op dominates the remote op it overlaps (LWW winner is the undo)", () => {
  // Same-agent scenario Pin 1 protects: another session/device of the SAME collaborator
  // writes a same-agent txn AFTER the local one, with a counter far ahead of the local
  // allocator's current high-water (as a real peer session's own allocator would have
  // minted many more ids by then). Absent applyExternal's clock-advance (`alloc.observe`),
  // the local allocator's own counter would still sit at its pre-remote high-water, so a
  // later local undo's fresh id could collide with or UNDER-rank the remote op --
  // silently losing the LWW race it must win.
  const alloc = createAllocator("user", 1);
  const base = doc(text(pid("base", 0), "hello")); // offsets 0..4
  let d = base;
  let h = emptyHistory("user");

  // local edit: bold "ell" (offsets 1..4, "h|ell|o")
  const localMarkId = alloc.alloc(1)[0]!; // pid("user", 1)
  const b1 = d;
  const t1: Transaction = tx({ origin: "user", agent: "user" }, addMark(d, 1, 4, "bold", localMarkId, true));
  d = apply(d, t1);
  h = commit(h, t1, b1);
  expect(attributesAt(d, 2).bold).toBe(true);

  // remote arrival: same agent "user" (another session), OVERLAPPING range, a counter
  // (500) far ahead of the local allocator's current high-water (2) -- mirrors the
  // equivalent Pin 1 gate in mount.applyExternal.test.ts.
  const remoteMarkId = pid("user", 500);
  const remoteTxn: Transaction = tx({ origin: "remote", agent: "user" }, addMark(d, 1, 4, "bold", remoteMarkId)); // remove (no value)
  d = applyExternalSim(d, alloc, remoteTxn); // apply + alloc.observe -- exactly what applyExternal does

  // local undo
  const { doc: d2, history: h2 } = undo(h, d, alloc, 0);
  const undoEntry = h2.log[h2.log.length - 1]!;
  const undoMarkOps = undoEntry.tx.ops.filter((op): op is MarkChange => op.op === "mark" && op.markOp.type === "bold");
  expect(undoMarkOps.length).toBeGreaterThan(0);
  for (const op of undoMarkOps) {
    expect(pidCompare(op.markOp.id, remoteMarkId), "the undo's counter-op must dominate the remote op it neutralizes").toBeGreaterThan(0);
  }
  // Materially: the overlap is restored to the entry's base (no bold), not stuck at whatever
  // the remote op left behind.
  expect(attributesAt(d2, 2).bold).toBeUndefined();
});

// --- Pin 3 — undo-over-remote-marks (NAMED) --------------------------------------------

// PIN 3 (undo-over-remote-marks, NAMED): the answer to "I hit undo and their highlight
// vanished/survived" -- both outcomes are correct, depending on OVERLAP and on pidCompare's
// agent-name-first LWW ordering (ADR 012), not on causal recency. This test pins the EXACT
// outcome for one concrete, deliberately chosen pair of agent names so the behavior is a
// spec line, not a debugging session:
//   - OUTSIDE the local edit's own span: the remote mark is untouched by undo (survives).
//   - INSIDE the overlap: undo's fresh counter-op (agent "user") pidCompare-dominates the
//     remote op (agent "peer" < "user") -- so here the remote highlight VANISHES, overwritten
//     by the local undo, even though the remote edit was itself unrelated to what's being
//     undone. Swap the agent names ("peer" > "user") and the remote mark would instead
//     SURVIVE the overlap -- this is genuinely agent-name-ordered LWW, not a bug.
test("PIN 3 (undo-over-remote-marks, NAMED): local undo restores its own base over the OVERLAP -- a same-type remote mark VANISHES there (pidCompare orders agent 'user' after 'peer') but SURVIVES outside the local edit's span", () => {
  const base = doc(text(pid("base", 0), "abcdefghij")); // offsets 0..9
  let d = base;
  let h = emptyHistory("user");
  const alloc = createAllocator("user", 1);

  // local mark edit: bold offsets [2,6) ("cdef")
  const b1 = d;
  const localId = alloc.alloc(1)[0]!;
  const t1: Transaction = tx({ origin: "user", agent: "user" }, addMark(d, 2, 6, "bold", localId, true));
  d = apply(d, t1);
  h = commit(h, t1, b1);
  expect(attributesAt(d, 3).bold).toBe(true);

  // An OVERLAPPING remote mark edit from a DIFFERENT collaborator, arriving BETWEEN the
  // local edit and the undo below (applied + observed -- exactly what applyExternal does).
  // Bold offsets [4,8) ("efgh"): overlaps the local edit's [2,6) at [4,6), and extends past
  // it at [6,8), which the local edit (and so the undo's restore domain) never touches.
  const remoteId = pid("peer", 1);
  const remoteTxn: Transaction = tx({ origin: "remote", agent: "peer" }, addMark(d, 4, 8, "bold", remoteId, true));
  d = applyExternalSim(d, alloc, remoteTxn);
  expect(attributesAt(d, 7).bold, "sanity: remote's own write took effect pre-undo").toBe(true);

  // local undo
  const { doc: d2 } = undo(h, d, alloc, 0);

  // Pure-local zone [2,4): no remote competition -- base-diff cleanly restores "no bold".
  expect(attributesAt(d2, 2).bold, "pure-local zone restores base").toBeUndefined();
  expect(attributesAt(d2, 3).bold, "pure-local zone restores base").toBeUndefined();

  // OVERLAP zone [4,6): undo's fresh counter-op (agent "user") outranks the remote op
  // (agent "peer") by pidCompare -- the remote highlight VANISHES here.
  expect(attributesAt(d2, 4).bold, "remote's mark in the OVERLAP is overwritten by the dominating undo").toBeUndefined();
  expect(attributesAt(d2, 5).bold, "remote's mark in the OVERLAP is overwritten by the dominating undo").toBeUndefined();

  // Outside zone [6,8): outside the local edit's own domain, so undo never emits a
  // competing op there -- the remote mark SURVIVES untouched.
  expect(attributesAt(d2, 6).bold, "remote's mark OUTSIDE the local edit's span survives untouched").toBe(true);
  expect(attributesAt(d2, 7).bold, "remote's mark OUTSIDE the local edit's span survives untouched").toBe(true);
});
