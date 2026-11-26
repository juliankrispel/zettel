import { expect, test } from "vitest";
import { pid, type PositionId } from "./ids.js";
import { text, marker, doc } from "./fixtures.js";
import { isDeleted, materialize, positionCount, type Doc } from "./doc.js";
import { applyOp, revive, type Op } from "./ops.js";
import { arrayStore } from "./array-store.js";
import { sumTree } from "./sumtree.js";
import type { Run } from "./runs.js";

// ── Task 6: liveness is a convergent LWW register ────────────────────────────
//
// Per position, liveness is a last-writer-wins register keyed by the op's
// `livenessId` stamp under `stampCompare` (the transaction's clock first, then agent, then
// counter; these transactions are clockless, so agent and counter decide). A delete/revive
// wins a position ONLY when its stamp strictly outranks the position's current livenessId
// (absent = −∞). The winner is the stampCompare-MAX op over everything that touched the
// position, so the outcome is independent of application order — that is convergence.

// Run a doc on both backends so the register logic is verified on the array oracle AND
// the sumTree (where revives take the rebuild-first path).
const onBoth = (runs: readonly Run[]): Doc[] => [
  { store: arrayStore(runs), markOps: [], unplaced: new Map() },
  { store: sumTree(runs), markOps: [], unplaced: new Map() },
];

const del = (ids: PositionId[], livenessId: PositionId): Op => ({ op: "splice", deleteIds: ids, livenessId });
const rev = (d: Doc, ids: PositionId[], livenessId: PositionId): Op => revive(d, ids, livenessId);

const p = pid("x", 0); // the contested position (single live char "a")
const baseRuns: Run[] = [text(p, "a")];

// Apply a sequence of ops to a fresh copy of the base on each backend; return the
// resolved liveness (dead?) and reading for each. Asserts both backends agree.
const resolve = (ops: Op[]): { dead: boolean; read: string } => {
  const results = onBoth(baseRuns).map((base) => {
    // Explicit lambda, not a bare `applyOp` reference: `reduce` calls its callback with
    // (acc, value, index, array), and applyOp's new optional third param would receive the
    // op's index as `onSkip` otherwise (see the note in transaction.ts's `apply`).
    // GATED BY TYPECHECK, not by a test in this file: reverting this line to bare
    // `ops.reduce(applyOp, base)` doesn't fail any assertion below (the ops here never take a
    // skip path), but it DOES fail `pnpm typecheck` (TS2769 on this line, TS2345 on the next) —
    // confirmed by reverting and running typecheck (2026-07-31, task 1 fix round).
    const out = ops.reduce((d, op) => applyOp(d, op), base);
    return { dead: isDeleted(out, p), read: materialize(out) };
  });
  expect(results[1]).toEqual(results[0]); // arrayStore ≡ sumTree
  return results[0]!;
};

test("delete-newer-than-revive → dead (both application orders converge)", () => {
  const r = pid("op", 1);
  const d = pid("op", 2); // same agent, higher counter ⇒ d > r
  const forward = resolve([rev(onBoth(baseRuns)[0]!, [p], r), del([p], d)]);
  const reverse = resolve([del([p], d), rev(onBoth(baseRuns)[0]!, [p], r)]);
  expect(forward.dead).toBe(true);
  expect(reverse).toEqual(forward); // convergence: same reading + liveness both orders
});

test("revive-newer-than-delete → live (both application orders converge)", () => {
  const d = pid("op", 1);
  const r = pid("op", 2); // r > d
  const forward = resolve([del([p], d), rev(onBoth(baseRuns)[0]!, [p], r)]);
  const reverse = resolve([rev(onBoth(baseRuns)[0]!, [p], r), del([p], d)]);
  expect(forward.dead).toBe(false);
  expect(forward.read).toBe("a");
  expect(reverse).toEqual(forward);
});

// Cross-agent edge — documents the v1 LWW-not-causal asymmetry. pidCompare is
// agent-first, so a causally-later delete may WIN or LOSE purely by agent id. The
// Task 10 ADR records the counter-first-Lamport escalation that would restore causal
// ordering; v1 deliberately keeps the simpler agent-first tiebreak.
test("cross-agent: causally-later delete WINS when its agent outranks (z:50 > a:100)", () => {
  // agent "a" revives p (a:100); agent "z" deletes p CAUSALLY LATER (z:50).
  // pidCompare(z:50, a:100): agent "z" > "a" ⇒ the delete wins ⇒ p dead.
  const forward = resolve([rev(onBoth(baseRuns)[0]!, [p], pid("a", 100)), del([p], pid("z", 50))]);
  const reverse = resolve([del([p], pid("z", 50)), rev(onBoth(baseRuns)[0]!, [p], pid("a", 100))]);
  expect(forward.dead).toBe(true); // the later delete wins — agent-first, not causal
  expect(reverse).toEqual(forward);
});

test("cross-agent MIRROR: causally-later delete LOSES when its agent is outranked (a:200 < z:10)", () => {
  // agent "z" revives p (z:10); agent "a" deletes p CAUSALLY LATER (a:200).
  // pidCompare(a:200, z:10): agent "a" < "z" ⇒ the delete loses ⇒ p stays live.
  const forward = resolve([rev(onBoth(baseRuns)[0]!, [p], pid("z", 10)), del([p], pid("a", 200))]);
  const reverse = resolve([del([p], pid("a", 200)), rev(onBoth(baseRuns)[0]!, [p], pid("z", 10))]);
  expect(forward.dead).toBe(false); // the later delete loses — the earlier revive's agent outranks it
  expect(forward.read).toBe("a");
  expect(reverse).toEqual(forward);
});

// ── Task 6 (pin d): no-growth ────────────────────────────────────────────────
//
// Deletion tombstones (never removes), and revive flips those tombstones back live
// WITHOUT re-minting ids. So delete-then-revive of the same ids restores the live
// count, never grows the FULL length, and introduces no new position ids.
const fullIds = (d: Doc): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text") for (let i = 0; i < r.text.length; i++) out.push(`${r.startId.agent}:${r.startId.counter + i}`);
    else out.push(`${r.id.agent}:${r.id.counter}`);
  }
  return out.sort();
};

test("no-growth: delete(range) then revive(sameIds) restores live count, never grows full length, mints no ids", () => {
  for (const base of onBoth([text(pid("x", 0), "abcde"), marker(pid("x", 5), "paragraph"), text(pid("x", 6), "fghij")])) {
    const full0 = base.store.fullLength();
    const live0 = positionCount(base);
    const ids0 = fullIds(base);
    const range = [pid("x", 1), pid("x", 2), pid("x", 3)]; // "bcd"

    const deleted = applyOp(base, del(range, pid("d", 0)));
    expect(deleted.store.fullLength()).toBe(full0);       // tombstones retained — full length unchanged
    expect(positionCount(deleted)).toBe(live0 - 3);        // three fewer live positions
    expect(fullIds(deleted)).toEqual(ids0);                // no ids removed

    const revived = applyOp(deleted, rev(deleted, range, pid("rev", 0)));
    expect(revived.store.fullLength()).toBe(full0);        // NEVER grows the full length
    expect(positionCount(revived)).toBe(live0);            // live count fully restored
    expect(fullIds(revived)).toEqual(ids0);                // no NEW ids minted (and none lost)
    expect(materialize(revived)).toBe(materialize(base));  // reading restored
  }
});
