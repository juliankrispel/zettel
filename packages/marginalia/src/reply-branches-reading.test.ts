import { test, expect, beforeAll } from "vitest";
import { apply, serializePositionId, pid, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildRetractReply, readThreads } from "./comments.js";
import { scene, mintRawInReplyTo } from "./branches-fixture.js";

beforeAll(() => registerCommentIsland());

const repliesOf = (d: Doc, handle: string, showDeleted = false) =>
  readThreads(d, { showDeleted }).find((t) => t.handle === handle)!.replies;

test("inReplyTo derives per reply: value verbatim, state resolved", () => {
  const s = scene();
  const [p0, p1, p2] = repliesOf(s.d(), s.handle);
  expect(p0!.inReplyTo).toBeUndefined();
  expect(p1!.inReplyTo).toEqual({ value: s.r0, state: "resolved" });
  expect(p2!.inReplyTo).toEqual({ value: s.r1, state: "resolved" });
});

test("B-G11 (states): a retracted target reads 'retracted' — reference never dropped, in default AND --show-deleted", () => {
  const s = scene();
  s.set(apply(s.d(), buildRetractReply(s.d(), "julian", s.j, s.handle, s.r1)));
  for (const showDeleted of [false, true]) {
    const rows = repliesOf(s.d(), s.handle, showDeleted);
    const follow = rows.find((r) => r.handle === s.r2)!;
    expect(follow.inReplyTo).toEqual({ value: s.r1, state: "retracted" });
  }
});

test("B-G11 (states): a value naming no boundary this slot ever held reads 'missing', value verbatim", () => {
  const s = scene();
  const forged = serializePositionId(pid("nobody", 7));
  // No builder mints this; write the mark op directly the way a hostile/foreign writer could.
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r2, forged, "mallory");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r2)!;
  expect(row.inReplyTo).toEqual({ value: forged, state: "missing" });
});

test("B-G11 (states): a forward reference to a later LIVE boundary reads 'resolved', value verbatim -- classification runs AFTER the walk completes, not mid-walk", () => {
  const s = scene();
  // r0 (created FIRST) forged to reference r2 (created LAST) -- a boundary this slot plainly
  // holds, just not yet walked at the moment r0's own row would have been classified mid-walk.
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r2, "mallory");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r0)!;
  expect(row.inReplyTo).toEqual({ value: s.r2, state: "resolved" });
});

test("B-G11 (states): a forward reference to a later RETRACTED boundary reads 'retracted', value verbatim", () => {
  const s = scene();
  let d2 = mintRawInReplyTo(s.d(), s.handle, s.r0, s.r2, "mallory");
  d2 = apply(d2, buildRetractReply(d2, "julian", s.j, s.handle, s.r2));
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r0)!;
  expect(row.inReplyTo).toEqual({ value: s.r2, state: "retracted" });
});

test("LWW: two live in-reply-to claims on one reply — pidCompare-max wins, never arrival order", () => {
  const s = scene();
  // second claim on r2 from a higher-sorting seat name; expect it to win regardless of order
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r2, s.r0, "zzz/late");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r2)!;
  expect(row.inReplyTo!.value).toBe(s.r0);
});
