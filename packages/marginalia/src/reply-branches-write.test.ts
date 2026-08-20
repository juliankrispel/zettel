import { test, expect, beforeAll } from "vitest";
import {
  createAllocator, apply, serializePositionId, pid, doc as mkDoc, marker, text,
  requireIsland, retiredSet, isLiveClaim, parsePositionId, offsetOf, resolveAnchor,
  type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildReply, buildReplyRich, buildEditReply, readThreads,
  BLOCK_MARK_TYPES, IN_REPLY_TO_MARK,
} from "./comments.js";

beforeAll(() => registerCommentIsland());

const prose = (): Doc => mkDoc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello world"));

const withThread = () => {
  const alloc = createAllocator("julian", 0);
  const base = prose();
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle, alloc };
};

const lastReplyHandle = (d: Doc, thread: string): string => {
  const t = readThreads(d, { showDeleted: true }).find((x) => x.handle === thread)!;
  return t.replies[t.replies.length - 1]!.handle;
};

// The thread's body slot, resolved the way `bodyDocOf` (comments.ts) resolves it — copied
// here rather than imported since `bodyDocOf` is not exported (spec: builder-only helper).
const bodySlotOf = (d: Doc, thread: string): Doc => {
  const hit = requireIsland(d, parsePositionId(thread));
  return hit.island.slots["body"] ?? mkDoc();
};

// Count LIVE `in-reply-to` add ops in the thread's body slot that COVER `replyHandle`'s marker
// at its CURRENT live offset. VERIFIED against a freshly built reply (2026-08-20, via a scratch
// vitest script logging the actual op — see task-2-report.md): the brief's assumed convention
// ("start.ref equals the marker id for a [off, off+1) addMark") does NOT hold under the model's
// DEFAULT (expanding) bias, which is what `IN_REPLY_TO_MARK` gets (it is not registered in
// `markConfig`, matching `lang`, which also is not) — `start.ref` resolves to the position
// BEFORE the marker instead, and that position can itself be retired by an edit (as B-G3's own
// edit does), so a literal `start.ref`-to-marker-id comparison passes for a fresh reply but
// fails after `buildEditReply`. Resolving coverage via `resolveAnchor` (half-open [start, end),
// exactly `liveMarkClaimsOn`'s and `attributesAt`'s own pattern in comments.ts) is bias-agnostic
// and survives the edit. This helper becomes obsolete when Task 3's `Reply.inReplyTo` lands;
// swap it for the reading then.
const countLiveInReplyTo = (d: Doc, thread: string, replyHandle: string): number => {
  const body = bodySlotOf(d, thread);
  const markerId = parsePositionId(replyHandle);
  const markerOffset = offsetOf(body, markerId);
  if (markerOffset === null) return 0;
  const retired = retiredSet(body.markOps);
  let count = 0;
  for (const op of body.markOps) {
    if (op.action !== "add" || op.type !== IN_REPLY_TO_MARK) continue;
    if (!isLiveClaim(op, retired)) continue;
    if (markerOffset < resolveAnchor(body, op.start) || markerOffset >= resolveAnchor(body, op.end)) continue;
    count++;
  }
  return count;
};

test("B-G12: a replyTo naming no reply boundary in this thread refuses whole-write", () => {
  const { doc, handle, alloc } = withThread();
  const foreign = serializePositionId(pid("nobody", 99));
  expect(() => buildReplyRich(doc, "julian", alloc, handle, [{ text: "hi", spans: [] }], foreign))
    .toThrow(/in-reply-to target names no reply/);
});

test("carrier: replyTo mints one in-reply-to mark on the new reply's first marker, value = target handle", () => {
  const { doc, handle, alloc } = withThread();
  const d1 = apply(doc, buildReply(doc, "julian", alloc, handle, "root turn"));
  const root = lastReplyHandle(d1, handle);
  const agentAlloc = createAllocator("advisor/claude", 0);
  const txn = buildReplyRich(d1, "advisor/claude", agentAlloc, handle, [{ text: "answer", spans: [] }], root);
  const marks = txn.ops.filter((op) => op.op === "mark" && op.markOp.type === IN_REPLY_TO_MARK);
  expect(marks.length).toBe(1);
  expect((marks[0] as { markOp: { value: unknown } }).markOp.value).toBe(root);
});

test("B-G3: buildEditReply preserves the in-reply-to claim, and the type is not retirable via BLOCK_MARK_TYPES", () => {
  expect((BLOCK_MARK_TYPES as readonly string[]).includes(IN_REPLY_TO_MARK)).toBe(false);
  const { doc, handle, alloc } = withThread();
  const d1 = apply(doc, buildReply(doc, "julian", alloc, handle, "root turn"));
  const root = lastReplyHandle(d1, handle);
  const agentAlloc = createAllocator("advisor/claude", 0);
  const d2 = apply(d1, buildReplyRich(d1, "advisor/claude", agentAlloc, handle, [{ text: "answer", spans: [] }], root));
  const answer = lastReplyHandle(d2, handle);
  const d3 = apply(d2, buildEditReply(d2, "advisor/claude", agentAlloc, handle, answer, [{ text: "answer, reworded", spans: [] }]));
  // Task 3's Reply.inReplyTo does not exist yet; assert at the mark-op level via the test
  // helper below, and swap this for the reading in Task 3.
  expect(countLiveInReplyTo(d3, handle, answer)).toBe(1);
});
