import { test, expect, beforeAll } from "vitest";
import {
  createAllocator, apply, serializePositionId, parsePositionId, pid, doc as mkDoc, marker, text,
  requireIsland, offsetOf, addMark, tx, type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReply, buildRetractReply, readThreads, IN_REPLY_TO_MARK } from "./comments.js";

beforeAll(() => registerCommentIsland());

// Shared scene: thread with root turn r0 (julian), answer r1 (advisor/claude, replyTo=r0),
// follow-up r2 (julian, replyTo=r1) — a chain of three.
const scene = () => {
  const j = createAllocator("julian", 0);
  const a = createAllocator("advisor/claude", 0);
  let d: Doc = mkDoc(marker(pid("x", 0), "paragraph"), text(pid("x", 1), "hello world"));
  const { txn, handle } = buildComment(d, "julian", j, 1, 6);
  d = apply(d, txn);
  const turn = (agent: string, alloc: ReturnType<typeof createAllocator>, body: string, replyTo?: string) => {
    d = apply(d, buildReply(d, agent, alloc, handle, body, replyTo));
    const t = readThreads(d, { showDeleted: true }).find((x) => x.handle === handle)!;
    return t.replies[t.replies.length - 1]!.handle;
  };
  const r0 = turn("julian", j, "root turn");
  const r1 = turn("advisor/claude", a, "answer", r0);
  const r2 = turn("julian", j, "follow-up", r1);
  return { d: () => d, set: (nd: Doc) => { d = nd; }, handle, j, a, r0, r1, r2, turn };
};

const repliesOf = (d: Doc, handle: string, showDeleted = false) =>
  readThreads(d, { showDeleted }).find((t) => t.handle === handle)!.replies;

// Test-only seam, mirroring `reply-branches-write.test.ts`'s `bodySlotOf`: resolve the thread's
// body slot the way `bodyDocOf` (comments.ts, not exported) resolves it, so this file has no
// import of a builder-only helper.
const bodySlotOf = (d: Doc, thread: string): Doc => {
  const hit = requireIsland(d, parsePositionId(thread));
  return hit.island.slots["body"] ?? mkDoc();
};

// Mints ONE raw `in-reply-to` add mark on `carrierHandle`'s own marker offset, value = `value`,
// under `agentName` — the shape a hostile/foreign writer could produce directly, bypassing
// `buildReplyRich`'s whole-write refusal (B-G12). Same op shape Task 2's builder emits
// (`addMark(slot, off, off + 1, IN_REPLY_TO_MARK, id, value, path)`), minted by hand rather than
// through the builder so a value naming no boundary this slot ever held (or a second claim
// racing an existing one) is constructible for the "missing" and "LWW" states.
const mintRawInReplyTo = (d: Doc, thread: string, carrierHandle: string, value: string, agentName: string): Doc => {
  const threadId = parsePositionId(thread);
  const slot = bodySlotOf(d, thread);
  const off = offsetOf(slot, parsePositionId(carrierHandle))!;
  const alloc = createAllocator(agentName, 0);
  const path = [{ islandId: threadId, slotId: "body" }];
  const markOp = addMark(slot, off, off + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, value, path);
  return apply(d, tx({ origin: "mint-raw-in-reply-to", agent: agentName }, markOp));
};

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

test("LWW: two live in-reply-to claims on one reply — pidCompare-max wins, never arrival order", () => {
  const s = scene();
  // second claim on r2 from a higher-sorting seat name; expect it to win regardless of order
  const d2 = mintRawInReplyTo(s.d(), s.handle, s.r2, s.r0, "zzz/late");
  const row = repliesOf(d2, s.handle).find((r) => r.handle === s.r2)!;
  expect(row.inReplyTo!.value).toBe(s.r0);
});
