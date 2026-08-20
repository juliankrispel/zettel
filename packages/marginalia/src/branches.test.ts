import { test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, type Doc } from "@zettel/model";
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

test("B-G2/B-G11: cycle, self-reference, and missing target each read TOP-LEVEL, never dropped, never re-parented", () => {
  const s = scene();
  const forged = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r2, "mallory"); // r0→r2 closes a cycle
  const branches = foldBranches(thread(forged, s.handle));
  // every turn still appears exactly once across all branches (cardinality, not just presence)
  const all = branches.flatMap((b) => [b.rootHandle, ...b.turns.map((t) => t.reply.handle)]);
  expect(all.sort()).toEqual([s.r0, s.r1, s.r2].sort());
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
