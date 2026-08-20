// Shared scene fixture for the reply-branches tests (extracted from
// reply-branches-reading.test.ts, Task 4): a comment thread with a chain of three turns
// (r0 root, r1 -> r0, r2 -> r1), plus a raw in-reply-to minting helper for constructing
// hostile/forged carrier claims that no builder would produce (cycles, foreign targets,
// LWW races). Reused by Task 5 (both-forms parity) and Task 7 (CLI rendering).
import {
  createAllocator, apply, serializePositionId, parsePositionId, pid, doc as mkDoc, marker, text,
  requireIsland, offsetOf, addMark, tx, type Doc,
} from "@zettel/model";
import { buildComment, buildReply, readThreads, IN_REPLY_TO_MARK } from "./comments.js";

// Shared scene: thread with root turn r0 (julian), answer r1 (advisor/claude, replyTo=r0),
// follow-up r2 (julian, replyTo=r1) — a chain of three.
export const scene = () => {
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

// Test-only seam, mirroring `reply-branches-write.test.ts`'s `bodySlotOf`: resolve the thread's
// body slot the way `bodyDocOf` (comments.ts, not exported) resolves it, so callers need no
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
// racing an existing one) is constructible for the "missing", "cycle", and "LWW" states.
export const mintRawInReplyTo = (d: Doc, thread: string, carrierHandle: string, value: string, agentName: string): Doc => {
  const threadId = parsePositionId(thread);
  const slot = bodySlotOf(d, thread);
  const off = offsetOf(slot, parsePositionId(carrierHandle))!;
  const alloc = createAllocator(agentName, 0);
  const path = [{ islandId: threadId, slotId: "body" }];
  const markOp = addMark(slot, off, off + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, value, path);
  return apply(d, tx({ origin: "mint-raw-in-reply-to", agent: agentName }, markOp));
};

// Re-exported so callers that only need the raw serializer for a forged foreign id do not need
// a second import of @zettel/model.
export { serializePositionId, pid };
