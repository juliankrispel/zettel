import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, spliceAt, tx, createAllocator, apply, positionCount, offsetOf,
  turnInto, blockTypeAt, parsePositionId, requireIsland, emptyDoc, type Doc, type PositionId,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads, type InlinePara } from "./index.js";

// PROBE (not a shipping gate): does a `blockType` MARK on a reply's REPLY_FIRST marker change
// the block's effective type WITHOUT disturbing the reply boundary?
//
// The reply body is a flat slot Doc; a reply is a delimiter convention over it, and the
// delimiter lives in the SAME field a block type would (`markerType`). Test 1 proves that
// collision is real rather than theoretical. Test 2 proves the mark escapes it.

beforeAll(() => registerCommentIsland());

const seedThread = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12);
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle };
};

// The thread's body slot, found the way comments.ts's own `bodyDocOf` finds it: through the
// resolution seam (spec §2), which checks `doc.unplaced` before falling back to the placed
// store walk -- `buildComment` now files unplaced, so a hand-rolled `store.runs()` scan would
// never find the island at all.
const bodyOf = (d: Doc, threadHandle: string): Doc =>
  requireIsland(d, parsePositionId(threadHandle)).island.slots["body"] ?? emptyDoc();

const para = (t: string): InlinePara[] => [{ text: t, spans: [] }];

// ---------------------------------------------------------------------------
// 1. THE HAZARD. Type a reply's opening marker as a real block type instead of "reply" and
//    the boundary signal is gone. Same agent twice, so opensNewReply's other two arms
//    (nothing-open, different-agent) cannot rescue it.
test("HAZARD: retyping the opening marker as list-item folds two same-agent replies into one", () => {
  const { doc: seeded, handle } = seedThread();

  const a = createAllocator("julian", 100);
  const afterFirst = apply(seeded, buildReplyRich(seeded, "julian", a, handle, para("first turn")));

  // A second reply from the SAME agent, whose opening marker is typed "list-item" — i.e. what
  // you would write if block types were stored in markerType.
  const b = createAllocator("julian", 200);
  const slot = bodyOf(afterFirst, handle);
  const threadId = { agent: "julian", counter: Number(handle.split(".")[0]) } as PositionId;
  const path = [{ islandId: threadId, slotId: "body" }];
  const content = [marker(b.alloc(1)[0]!, "list-item"), text(b.alloc(11)[0]!, "second turn")];
  const splice = spliceAt(slot, positionCount(slot), 0, content, undefined, path);
  const afterSecond = apply(afterFirst, tx({ origin: "reply", agent: "julian" }, splice));

  const thread = readThreads(afterSecond).find((t) => t.handle === handle)!;
  expect(
    thread.replies.length,
    "markerType carries the boundary; overwriting it with a block type loses the reply split",
  ).toBe(1);
});

// ---------------------------------------------------------------------------
// 2. THE ESCAPE. Keep markerType="reply" (boundary untouched) and put the block type in a
//    `blockType` MARK — the same mechanism setBlockType already uses in the main document.
test("ESCAPE: a blockType MARK retypes the block and leaves the reply boundary intact", () => {
  const { doc: seeded, handle } = seedThread();

  const a = createAllocator("julian", 100);
  const afterFirst = apply(seeded, buildReplyRich(seeded, "julian", a, handle, para("first turn")));

  const b = createAllocator("julian", 200);
  const afterSecond = apply(afterFirst, buildReplyRich(afterFirst, "julian", b, handle, para("second turn")));

  const before = readThreads(afterSecond).find((t) => t.handle === handle)!;
  expect(before.replies.length, "baseline: two buildReplyRich calls, two replies").toBe(2);

  // Mark the SECOND reply's opening marker as a list item.
  const secondHandle = before.replies[1]!.handle;
  const [c, agB64] = secondHandle.split(".");
  const markerId = { agent: Buffer.from(agB64!, "base64url").toString("utf8"), counter: Number(c) } as PositionId;
  const threadId = { agent: "julian", counter: Number(handle.split(".")[0]) } as PositionId;
  const path = [{ islandId: threadId, slotId: "body" }];
  const slot = bodyOf(afterSecond, handle);

  const m = createAllocator("julian", 300);
  const markChange = turnInto(slot, markerId, "list-item", m.alloc(1)[0]!, path);
  const afterMark = apply(afterSecond, tx({ origin: "turn-into", agent: "julian" }, markChange));

  // (a) the boundary survived
  const after = readThreads(afterMark).find((t) => t.handle === handle)!;
  expect(after.replies.length, "the blockType mark must not disturb reply segmentation").toBe(2);
  expect(after.replies.map((r) => r.text)).toEqual(["first turn", "second turn"]);

  // (b) the raw markerType is untouched — which is WHY the boundary survived
  const markedSlot = bodyOf(afterMark, handle);
  const raw = [...markedSlot.store.runs()].find(
    (r) => r.kind === "marker" && r.id.agent === markerId.agent && r.id.counter === markerId.counter,
  )!;
  expect((raw as { markerType: string }).markerType, "boundary signal preserved in the run").toBe("reply");

  // (c) but the EFFECTIVE type is now list-item
  const off = offsetOf(markedSlot, markerId)!;
  expect(blockTypeAt(markedSlot, off), "effective block type comes from the mark").toBe("list-item");

  // (d) and it landed on EXACTLY that block — the first reply is untouched. Without this the
  // assertion above would also pass for a mark that blanketed the whole slot.
  const firstHandle = after.replies[0]!.handle;
  const [fc, fagB64] = firstHandle.split(".");
  const firstId = { agent: Buffer.from(fagB64!, "base64url").toString("utf8"), counter: Number(fc) } as PositionId;
  expect(blockTypeAt(markedSlot, offsetOf(markedSlot, firstId)!), "the other reply keeps its own type").toBeUndefined();
});
