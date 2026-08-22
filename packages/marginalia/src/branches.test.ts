import { test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, createAllocator, pid, serializePositionId, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildRetractReply, buildResolve, readThreads } from "./comments.js";
import { foldBranches, branchMembers } from "./branches.js";
import { scene, mintRawInReplyTo } from "./branches-fixture.js";
// scene(): { d, set, handle, j, a, r0, r1, r2, turn } — r0 root, r1→r0, r2→r1 (chain of three)

beforeAll(() => registerCommentIsland());
const thread = (d: Doc, handle: string, showDeleted = false) =>
  readThreads(d, { showDeleted }).find((t) => t.handle === handle)!;

test("B-G2: a chain of three folds to ONE branch — one level, pointer on the deep turn", () => {
  const s = scene();
  const [b] = foldBranches(thread(s.d(), s.handle));
  expect(foldBranches(thread(s.d(), s.handle)).length).toBe(1);
  expect(b!.rootHandle).toBe(s.r0);
  expect(b!.turns.map((t) => t.reply.handle)).toEqual([s.r1, s.r2]);   // record order
  expect(b!.turns[0]!.pointsAt).toBeNull();                            // immediate target IS the root
  expect(b!.turns[1]!.pointsAt).toBe(s.r1);                            // deep turn carries the pointer
});

test("B-G2: sibling branches stay separate; top-level referenceless turns each root their own", () => {
  const s = scene();
  const r3 = s.turn("julian", s.j, "second approach");                 // top-level, no reference
  const r4 = s.turn("advisor/claude", s.a, "answer to the second", r3);
  const branches = foldBranches(thread(s.d(), s.handle));
  expect(branches.map((b) => b.rootHandle)).toEqual([s.r0, r3]);
  expect(branches[1]!.turns.map((t) => t.reply.handle)).toEqual([r4]);
});

// FOUR SEPARATELY-NAMED CASES, one mechanism apiece, chosen because `rootOf`'s two guards
// (`seen.has` the fast-path exit, the hop cap the correctness bound -- see branches.ts) return
// the IDENTICAL `start.handle` on every arm, so no assertion on the *return value alone* can ever
// tell which guard fired. What CAN be asserted, and is asserted below: the observable BEHAVIOR --
// quarantine (every affected turn becomes ITS OWN root: never dropped, never silently re-parented
// onto a corrupted or ambiguous ancestor) and cardinality (every turn in the thread appears
// exactly once across all branches, whichever mechanism resolved it). Each case below poisons the
// scene()'s existing r0 (the chain's true root) a different way; because `rootOf` reruns from
// EVERY reply and a walker's own `seen` set is seeded with its OWN start handle, a defect planted
// at r0 makes r1 and r2 -- which walk THROUGH r0 to find their ultimate root -- ALSO revisit or
// dead-end there and quarantine to THEIR OWN start, not to r0. That cascade is not a bug this
// slice introduces: it is `rootOf`'s documented policy ("quarantine, never drop, never guess")
// applied uniformly regardless of where in the chain the defect sits.

test("B-G2/B-G11: a self-reference quarantines the turn to its own root (cardinality holds)", () => {
  const s = scene();
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r0, "mallory"); // r0 -> r0
  const branches = foldBranches(thread(forged, s.handle));
  expect(branches.map((b) => b.rootHandle).sort()).toEqual([s.r0, s.r1, s.r2].sort());
  for (const b of branches) expect(b.turns).toEqual([]);               // quarantine: nothing nests
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());               // cardinality
});

test("B-G2/B-G11: a mutual two-node cycle quarantines both turns to their own roots (cardinality holds)", () => {
  const s = scene();
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r1, "mallory"); // r0 -> r1, r1 already -> r0 (real)
  const branches = foldBranches(thread(forged, s.handle));
  expect(branches.map((b) => b.rootHandle).sort()).toEqual([s.r0, s.r1, s.r2].sort());
  for (const b of branches) expect(b.turns).toEqual([]);               // quarantine: both ends top-level
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());               // cardinality
});

test("B-G2/B-G11: a reference naming no boundary this slot ever held quarantines the turn to its own root (cardinality holds)", () => {
  const s = scene();
  const foreign = serializePositionId(pid("nobody", 7));                // never a boundary in this slot
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, foreign, "mallory");
  const branches = foldBranches(thread(forged, s.handle));
  expect(branches.map((b) => b.rootHandle).sort()).toEqual([s.r0, s.r1, s.r2].sort());
  for (const b of branches) expect(b.turns).toEqual([]);
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());               // cardinality
});

test("B-G2/B-G11: a forged reference to a REAL later boundary is a genuine cycle (r0->r2->r1->r0) -- quarantines every member, cardinality holds", () => {
  const s = scene();
  // r0 -> r2 forges a THIRD link closing r0->r2->r1->r0. Before the forward-reference fix (see
  // comments.ts's deferred classification), this read back as "missing" (r2 hadn't been walked
  // yet when r0's own row classified) and only ever exercised the "missing" arm below, never
  // `seen.has` -- see task-4-report.md's fix report for the full finding. With classification
  // deferred to AFTER readReplies' walk completes, r0's reference to r2 now correctly resolves
  // "resolved" (r2 is a real, live boundary), making this a genuine cycle that reaches `seen.has`.
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r2, "mallory");
  const branches = foldBranches(thread(forged, s.handle));
  expect(branches.map((b) => b.rootHandle).sort()).toEqual([s.r0, s.r1, s.r2].sort());
  for (const b of branches) expect(b.turns).toEqual([]);
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());               // cardinality
});

test("B-G11: retracted root — turns stay in the branch; default view gets the placeholder fields", () => {
  const s = scene();
  s.set(apply(s.d(), buildRetractReply(s.d(), "julian", s.j, s.handle, s.r0)));
  const branches = foldBranches(thread(s.d(), s.handle));           // default view: r0's row hidden
  const b = branches.find((x) => x.rootHandle === s.r0)!;
  expect(b.root).toBeNull();
  expect(b.rootRetractedBy).toBe("julian");
  expect(b.turns.map((t) => t.reply.handle)).toEqual([s.r1, s.r2]); // never re-parented
  const shown = foldBranches(thread(s.d(), s.handle, true));        // --show-deleted: real row back
  expect(shown.find((x) => x.rootHandle === s.r0)!.root).not.toBeNull();
});

// THE FOLD HALF of the by-name fix (spec §3.1 + §4). A MID-CHAIN turn is retracted and a fresh
// turn answers it — the shape `answer` produces whenever the summoning turn has since been
// retracted, and the one plain-builder traffic pattern every other gate in this file misses
// because they all answer a LIVE target. Under `showDeleted` the retracted row is present and its
// reference is readable, so the walk continues THROUGH it to the true root: the branch stays one
// branch and the new turn is addressed to the branch, not to the tombstone alone. Before the fix
// `rootOf` stopped at the tombstone (its `inReplyTo` was unreadable at a dead marker's offset) and
// derived a branch of ONE, whose membership after the self-skip was empty — the divergence from
// the butler's envelope fold that tools/butler/test/branch-routing.test.ts now gates.
test("B-G11: a retracted MID-CHAIN turn is walked THROUGH — the branch keeps its true root", () => {
  const s = scene();
  s.set(apply(s.d(), buildRetractReply(s.d(), "advisor/claude", s.a, s.handle, s.r1))); // r1: r0 <- r1 <- r2
  const r3 = s.turn("nik", createAllocator("nik", 0), "answering the retracted turn", s.r1);
  const t = thread(s.d(), s.handle, true);
  const branches = foldBranches(t);
  expect(branches.map((b) => b.rootHandle)).toEqual([s.r0]);            // ONE branch, rooted at the true root
  expect(branches[0]!.turns.map((x) => x.reply.handle)).toEqual([s.r1, s.r2, r3]);
  expect(branches[0]!.turns.find((x) => x.reply.handle === r3)!.pointsAt).toBe(s.r1); // pointer preserved
  // Membership is live turns only (Q3): advisor/claude's single turn is the retracted one.
  expect(branchMembers(t, branches[0]!)).toEqual(["julian", "nik"]);
});

test("membership: live turns only, root included; resolve empties it; reopen restores it", () => {
  const s = scene();
  let t = thread(s.d(), s.handle);
  let [b] = foldBranches(t);
  expect([...branchMembers(t, b!)].sort()).toEqual(["advisor/claude", "julian"]);
  s.set(apply(s.d(), buildRetractReply(s.d(), "advisor/claude", s.a, s.handle, s.r1)));
  t = thread(s.d(), s.handle);
  [b] = foldBranches(t);
  expect(branchMembers(t, b!)).toEqual(["julian"]);                 // Q3 ruling: retract withdraws
  s.set(apply(s.d(), buildResolve(s.d(), "julian", s.j, s.handle)));
  t = thread(s.d(), s.handle);
  expect(branchMembers(t, foldBranches(t)[0]!)).toEqual([]);        // B-G7 derivation half
});

test("B-G5 (fence): branches.ts imports only comments.js types — never the store or placement", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "branches.ts"), "utf8");
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  expect(imports.every((i) => i === "./comments.js" || i === "@zettel/model")).toBe(true);
  expect(src.includes("store.runs")).toBe(false);
  expect(src.includes("unplaced")).toBe(false);
});
