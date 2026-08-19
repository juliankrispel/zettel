// Task 7 (writers): filing unplaced, the builder seam, retract by name.
//
// `buildComment` stops splicing (spec §4) -- a filing becomes ONE transaction of
// `[island-file(island), anchor mark add]`, no marginalia region, no island ever inside a
// splice. `buildReplyRich`/`applyToSlot` already route through the seam (Task 6); this file's
// G11 is the ACCEPTANCE gate for that plumbing, proven the way the spec insists (§2): a SECOND
// reply carrying an INLINE MARK, not a one-plain-reply gate (green against both known defects
// and proves neither). `buildRetractThread` gains an unplaced arm: retire-by-name, no splice,
// no livenessId, unconditionally landing regardless of seat rank (ADR 019).
import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, tx, serializePositionId, emptyDoc,
  IslandAbsentError,
  type MarkChange,
} from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildReply, buildReplyRich, buildRetractThread, buildResolve, buildReact,
  readThreads, COMMENT_MARK, type InlinePara,
} from "./index.js";

beforeAll(() => registerCommentIsland());

// A tiny seeded doc: one paragraph block "hello world" (marker at position 0, text at
// positions 1..11) -- mirrors marginalia.test.ts's own `seed`, minus the buildComment call
// (every test here decides for itself whether/how to file).
const seed = (agent = "julian") => {
  const alloc = createAllocator(agent, 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  return { base, alloc };
};

test("G3 + Pin 4, one gate: filing = island-file + anchor mark, and NO island inside any splice", () => {
  const { base, alloc } = seed();
  const { txn, handle } = buildComment(base, "cc/t", alloc, 1, 6);

  // POSITIVE control on values only the filing can mint (Pin 4):
  const adds = txn.ops.filter((o) => o.op === "island-file");
  expect(adds).toHaveLength(1);
  expect(adds[0]!.island.islandType).toBe("comment-thread");
  expect(serializePositionId(adds[0]!.island.id)).toBe(handle);
  const marks = txn.ops.filter((o) => o.op === "mark" && o.markOp.action === "add");
  expect(marks).toHaveLength(1);
  expect((marks[0] as MarkChange).markOp.value).toBe(handle);

  // ABSENCE in the SAME gate: no island run inside any splice's inserted content...
  for (const o of txn.ops) if (o.op === "splice")
    expect((o.insert?.content ?? []).every((r) => r.kind !== "island")).toBe(true);
  // ...and no marginalia marker minted for a new filing.
  expect(txn.ops.every((o) => o.op !== "splice" || (o.insert?.content ?? []).every((r) => r.kind !== "marker"))).toBe(true);
});

test("G11 -- THE seam gate, ruling 1 verbatim: a SECOND reply carrying an INLINE MARK", () => {
  const { base, alloc } = seed();
  const { txn: fileTxn, handle } = buildComment(base, "julian", alloc, 1, 6);
  let d = apply(base, fileTxn);

  d = apply(d, buildReply(d, "julian", alloc, handle, "first"));

  const second: InlinePara = { text: "bold word", spans: [{ type: "bold", from: 0, to: 4 }] };
  d = apply(d, buildReplyRich(d, "julian", alloc, handle, [second]));

  const thread = readThreads(d).find((t) => t.handle === handle)!;
  // ORDER: mutation 6 (a fresh empty slot replacing the folded write) loses the FIRST reply --
  // this assertion is what reds under it.
  expect(thread.replies.map((r) => r.text)).toEqual(["first", "bold word"]);
  // OFFSETS: mutation 8 (applyToSlot computed against the PRE-splice doc) resolves the mark
  // against the wrong base and puts the span in the wrong place -- this assertion is what reds
  // under it. Block-local offsets: the bold span covers "bold" (0..4) inside "bold word".
  const secondBlock = thread.replies[1]!.blocks[0]!;
  expect(secondBlock.text).toBe("bold word");
  expect(secondBlock.marks).toEqual([{ type: "bold", from: 0, to: 4 }]);
});

// Already green under Task 6's migration (`bodyDocOf` -> `requireIsland`): a builder aimed at a
// thread that was NEVER filed throws before any op is minted, regardless of placement. Recorded
// here (not skipped) because mutation 7 (dropping the seam's unplaced branch in `findIsland`)
// changes what a LIVE unplaced thread resolves to, not what an absent one does -- this gate's
// job is the absent case, and it does not move under that mutation. Kept as the builder half of
// G13; the skip-receipt half lives in the model's own ops tests.
test("G13 (builder half): a reply aimed at an absent thread throws IslandAbsentError before any op is minted", () => {
  const { base, alloc } = seed();
  const bogus = serializePositionId(alloc.alloc(1)[0]!); // allocated, never filed
  const watermark = alloc.alloc(1)[0]!.counter;
  expect(() => buildReply(base, "julian", alloc, bogus, "hi")).toThrow(IslandAbsentError);
  // "before any op is minted": the throwing call consumed no counters of its own -- the next
  // fresh id is exactly one past the watermark, not further.
  expect(alloc.alloc(1)[0]!.counter).toBe(watermark + 1);
});

test("retract, unplaced arm: [retireIsland, retireMark] -- no splice, no livenessId; a lower-sorting seat's retract of julian's thread lands (G5 write half -- retirement cannot lose)", () => {
  const { base, alloc } = seed("julian");
  const { txn: fileTxn, handle } = buildComment(base, "julian", alloc, 1, 6);
  const filed = apply(base, fileTxn);

  expect("advisor/claude" < "julian", "fixture: the retractor really does sort below the author").toBe(true);
  const retractorAlloc = createAllocator("advisor/claude", 0);
  const retractTxn = buildRetractThread(filed, "advisor/claude", retractorAlloc, handle);

  // NO SPLICE, NO LIVENESSID: every op is a bare mark-remove.
  expect(retractTxn.ops).toHaveLength(2);
  expect(retractTxn.ops.every((o) => o.op === "mark")).toBe(true);
  const [retireIslandOp, retireMarkOp] = retractTxn.ops as [MarkChange, MarkChange];
  expect(retireIslandOp.markOp.action).toBe("remove");
  expect(retireIslandOp.markOp.type).toBe("island-retire");
  expect(retireIslandOp.markOp.target && serializePositionId(retireIslandOp.markOp.target)).toBe(handle);
  expect(retireMarkOp.markOp.action).toBe("remove");
  expect(retireMarkOp.markOp.type).toBe(COMMENT_MARK);

  // RETIREMENT CANNOT LOSE: a seat sorting below the author still lands the retraction.
  const after = apply(filed, retractTxn);
  expect(readThreads(after).some((t) => t.handle === handle), "hidden from the default reading").toBe(false);
  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === handle)!;
  expect(shown.deleted).toBe(true);
  expect(shown.deletedBy).toBe("advisor/claude");
});

// Independent of whether buildComment itself has been migrated: this seeds the unplaced island
// DIRECTLY (the same one-op shape `island-file` mints), isolating the claim to the seam
// `applyOp`'s island-change arm already grew (Task 2/3) -- already green, documented here with
// its reason rather than pretended new. It still guards something real: mutation 7 (dropping
// the seam's unplaced branch in `findIsland`) reds this gate too, because `setResolved`/`react`
// resolve their target through the identical `findIsland` call `applyOp`'s island arm makes.
test("setResolved and react reach an unplaced thread (island op through the seam)", () => {
  const { base, alloc } = seed();
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const filed = apply(base, tx(
    { origin: "test", agent: "julian" },
    { op: "island-file", island: commentThreadIsland(threadId, emptyDoc()) },
  ));

  const resolved = apply(filed, buildResolve(filed, "julian", alloc, handle));
  expect(readThreads(resolved).find((t) => t.handle === handle)?.resolved).toBe(true);

  const reacted = apply(resolved, buildReact(resolved, "julian", alloc, handle, handle, "👍", true));
  const thread = readThreads(reacted).find((t) => t.handle === handle)!;
  expect(thread.reactions.some((r) => r.emoji === "👍" && r.agents.includes("julian"))).toBe(true);
});
