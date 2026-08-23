import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, spliceAt, tx, createAllocator, apply, parsePositionId, serializePositionId, type Doc, type Splice } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReply, buildReplyRich, buildRetractReply, readThreads, type InlinePara } from "./index.js";

// Fix round 1, gate 2: the reply-boundary rule now opens a new reply on a change of minting
// agent, not just on REPLY_FIRST. This proves that rule is a no-op for everything the current
// builders (buildReply, buildReplyRich) actually produce -- BY CONSTRUCTION, not by asserting
// the rule's own logic back at itself. The one shape the rule newly separates (two agents, both
// typed REPLY_CONT) is not something either builder can produce: every marker `alloc.alloc(1)`
// mints in one call carries that call's own agent, so a single buildReply/buildReplyRich call
// never spans two agents, and this file's fixtures reflect that -- one agent per call, several
// calls per thread, exactly how a real multi-person thread is built.

beforeAll(() => registerCommentIsland());

const seedThread = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle };
};

test("well-formed: replies from two different agents stay two replies, each under its own author", () => {
  const { doc: seeded, handle } = seedThread();

  const julianAlloc = createAllocator("julian", 100);
  const afterJulian = apply(seeded, buildReply(seeded, "julian", julianAlloc, handle, "first turn"));

  const otherAlloc = createAllocator("cc/other", 0);
  const afterOther = apply(afterJulian, buildReply(afterJulian, "cc/other", otherAlloc, handle, "second turn"));

  const thread = readThreads(afterOther).find((t) => t.handle === handle)!;
  expect(thread.replies.length, "each buildReply call is REPLY_FIRST -- two calls, two replies").toBe(2);
  expect(thread.replies.map((r) => r.author)).toEqual(["julian", "cc/other"]);
  expect(thread.replies[0]!.text).toBe("first turn");
  expect(thread.replies[1]!.text).toBe("second turn");
});

test("well-formed: buildReplyRich's own multi-paragraph reply from ONE agent still merges into ONE reply", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const paras: InlinePara[] = [
    { text: "para one", spans: [] },
    { text: "para two", spans: [] },
  ];
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, paras));
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  // The regression this rule change could plausibly cause: the new "different agent" arm firing
  // on a SAME-agent continuation and splitting it into two replies. It must not -- both blocks
  // are minted by the same alloc, hence the same agent, so the boundary rule's third arm never
  // opens here, and the two paragraphs stay one Reply, exactly as marginalia.test.ts already
  // pins for the pre-fix reader.
  expect(thread.replies.length, "two paragraphs from one author, one reply, unchanged by the fix").toBe(1);
  expect(thread.replies[0]!.author).toBe("julian");
  expect(thread.replies[0]!.blocks.length).toBe(2);
  expect(thread.replies[0]!.blocks[0]!.text).toBe("para one");
  expect(thread.replies[0]!.blocks[1]!.text).toBe("para two");
});

test("well-formed: three replies from three agents (A, B, A again) read back in seq order with correct authors", () => {
  const { doc: seeded, handle } = seedThread();
  const a1 = apply(seeded, buildReply(seeded, "julian", createAllocator("julian", 100), handle, "julian one"));
  const b1 = apply(a1, buildReply(a1, "cc/other", createAllocator("cc/other", 0), handle, "other one"));
  const a2 = apply(b1, buildReply(b1, "julian", createAllocator("julian", 200), handle, "julian two"));

  const thread = readThreads(a2).find((t) => t.handle === handle)!;
  expect(thread.replies.map((r) => r.author)).toEqual(["julian", "cc/other", "julian"]);
  expect(thread.replies.map((r) => r.text)).toEqual(["julian one", "other one", "julian two"]);
});

// Build the specimen's exact legacy shape by hand: two blocks, TWO agents, BOTH typed
// REPLY_CONT ("paragraph") -- neither builder in this repo can mint this (buildReply/
// buildReplyRich always type a reply's first block REPLY_FIRST), which is exactly why it took
// hand-authored ops in the real record to produce it. Each call is its own path-scoped splice
// transaction, applied in sequence, mirroring how two agents' transactions actually arrive.
const buildLegacyTwoAgentReply = (seeded: Doc, threadHandle: string) => {
  const threadId = parsePositionId(threadHandle);
  const path = [{ islandId: threadId, slotId: "body" }];

  const firstAlloc = createAllocator("julian", 100);
  const firstIds = firstAlloc.alloc(2); // [markerId, textStartId] for "hi"
  const block1 = spliceAt(doc(), 0, 0, [marker(firstIds[0]!, "paragraph"), text(firstIds[1]!, "hi")], "doc-start", path);
  const afterBlock1 = apply(seeded, tx({ origin: "reply", agent: "julian" }, block1));

  const secondAlloc = createAllocator("cc/legacy", 0);
  const secondIds = secondAlloc.alloc(2); // [markerId, textStartId] for "bye"
  const lastCharOfBlock1 = { agent: firstIds[1]!.agent, counter: firstIds[1]!.counter + 1 }; // "hi" is 2 chars
  const block2 = spliceAt(afterBlock1, 2, 0, [marker(secondIds[0]!, "paragraph"), text(secondIds[1]!, "bye")], lastCharOfBlock1, path);
  const afterBlock2 = apply(afterBlock1, tx({ origin: "reply", agent: "cc/legacy" }, block2));

  return { doc: afterBlock2, block1Handle: firstIds[0]!, block2Handle: secondIds[0]! };
};

test("fixture: the legacy two-agent, both-REPLY_CONT shape reads as two replies with correct authors", () => {
  const { doc: seeded, handle } = seedThread();
  const { doc: withLegacy } = buildLegacyTwoAgentReply(seeded, handle);
  const thread = readThreads(withLegacy).find((t) => t.handle === handle)!;
  expect(thread.replies.map((r) => r.author)).toEqual(["julian", "cc/legacy"]);
  expect(thread.replies.map((r) => r.text)).toEqual(["hi", "bye"]);
});

// Fix round 1, gate 3: `replyBlockRange` used to require the target marker's OWN type to be
// REPLY_FIRST before it would even find it -- so a reply whose boundary marker is legacy-typed
// REPLY_CONT (a shape `readThreads` can now hand back a handle for) could never be retracted:
// `buildRetractReply` threw "reply block not found". Retract the SECOND (foreign-agent,
// REPLY_CONT-typed) block by its own handle and confirm the round-trip: hidden by default,
// present + correctly attributed under `showDeleted`, and the FIRST reply is untouched.
test("retract round-trip on a legacy-shaped reply handle (REPLY_CONT-typed boundary, foreign agent)", () => {
  const { doc: seeded, handle: threadHandle } = seedThread();
  const { doc: withLegacy, block2Handle } = buildLegacyTwoAgentReply(seeded, threadHandle);
  const replyHandle = serializePositionId(block2Handle);

  const retractAlloc = createAllocator("cc/retractor", 0);
  const retractTxn = buildRetractReply(withLegacy, "cc/retractor", retractAlloc, threadHandle, replyHandle);
  const after = apply(withLegacy, retractTxn);

  const defaultRead = readThreads(after).find((t) => t.handle === threadHandle)!;
  expect(defaultRead.replies.map((r) => r.author), "retracted reply hidden by default; the first is untouched").toEqual(["julian"]);
  expect(defaultRead.replies[0]!.text).toBe("hi");

  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === threadHandle)!;
  expect(shown.replies.map((r) => r.author)).toEqual(["julian", "cc/legacy"]);
  expect(shown.replies[1]!.deleted).toBe(true);
  expect(shown.replies[1]!.deletedBy).toBe("cc/retractor");
  expect(shown.replies[1]!.text).toBe("bye"); // append-only: retraction hides, never erases the text
});

// Fix round 2: `replyBlockRange` widened to "find the marker by id, never by type" (round 1,
// above) also widened it to accept ANY id -- including a CONTINUATION block's, which does not
// open a reply at all. Probed against the real record: thread 919.julian is a 5-paragraph
// buildReplyRich reply by ONE agent (cc/confident-pasteur-d734d6); retracting its THIRD block's
// own marker id used to throw "reply block not found" (the type check refused it) and, after
// round 1, silently succeeded -- the reply dropped from 5 blocks to 2, invisible in BOTH
// readings (`deleted: false` even under `showDeleted`, no `[retracted by …]` anywhere). No
// reader hands out a continuation block's id today (`Reply.handle` is always the first block),
// so this is unreachable through this repo's own callers -- but the function must refuse it
// itself, not rely on every future caller being well-behaved. This builds the shape THE REAL
// THREAD has (one agent, five paragraphs, via the real `buildReplyRich`) and targets the third
// paragraph's own marker id directly.
test("retract refuses a continuation-block marker id, loudly (the pre-round-1 refusal, restored)", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("cc/five", 0);
  const paras: InlinePara[] = [1, 2, 3, 4, 5].map((n) => ({ text: `para ${n}`, spans: [] }));
  const txn = buildReplyRich(seeded, "cc/five", alloc, handle, paras);
  const after = apply(seeded, txn);

  const splice = txn.ops[0] as Splice;
  const markerIds = (splice.insert?.content ?? []).filter((r) => r.kind === "marker").map((r) => r.id);
  expect(markerIds.length, "fixture: five paragraphs, five block markers").toBe(5);
  const thirdBlockId = markerIds[2]!; // a continuation marker: REPLY_CONT-typed, same agent as block 1

  const retractAlloc = createAllocator("cc/retractor", 0);
  expect(() => buildRetractReply(after, "cc/retractor", retractAlloc, handle, serializePositionId(thirdBlockId)))
    .toThrow(/reply block not found/);
});

// --- A TOMBSTONED MARKER HAS NO LIVE OFFSET, so it must claim nothing -------------------------
//
// `offset` does not advance past a dead run, so the number captured at a tombstoned marker is the
// live offset of the first LIVE position after the tombstoned region -- the NEXT reply's marker.
// `blockTypeAt`/`attributesAt` at that offset return THAT block's claims, so a retracted reply
// wore its neighbour's block type. Reachable from `zettel read --comments --show-deleted` and
// the Newsprint page (the seam demo and homepage panel that could also reach it are retired);
// measured against a real record before this gate existed, a
// retracted plain-prose reply rendered as the `python` fence that followed it.
//
// The in-source comment at the capture site used to call the dead case "harmless rather than
// wrong". It was wrong, and a load-bearing comment that is false is a defect in itself.
const seedRetractedThenTyped = (typed: InlinePara) => {
  const { doc: seeded, handle } = seedThread();
  const authorAlloc = createAllocator("julian", 100);
  let d = apply(seeded, buildReplyRich(seeded, "julian", authorAlloc, handle, [{ text: "just plain prose", spans: [] }]));
  const proseHandle = readThreads(d).find((t) => t.handle === handle)!.replies[0]!.handle;

  const otherAlloc = createAllocator("cc/other", 0);
  d = apply(d, buildReplyRich(d, "cc/other", otherAlloc, handle, [typed]));

  const retractAlloc = createAllocator("cc/retractor", 0);
  d = apply(d, buildRetractReply(d, "cc/retractor", retractAlloc, handle, proseHandle));
  return { doc: d, handle };
};

test("a retracted prose reply does not borrow the following reply's code fence", () => {
  const { doc: d, handle } = seedRetractedThenTyped({ text: "x = 1", spans: [], kind: "code", lang: "python" });
  const shown = readThreads(d, { showDeleted: true }).find((t) => t.handle === handle)!;
  expect(shown.replies[0]!.deleted, "fixture: the prose reply is the retracted one").toBe(true);
  expect(shown.replies[0]!.blocks[0]!.kind, "a dead marker claims nothing; paragraph is the ground state").toBe("paragraph");
  expect(shown.replies[0]!.blocks[0]!.lang, "and it borrows no lang either").toBeUndefined();
  // The control: the LIVE reply below still reads its own claims correctly. A fix that simply
  // stopped reading marks for everyone would pass the assertions above and fail this one.
  expect(shown.replies[1]!.blocks[0]!.kind).toBe("code");
  expect(shown.replies[1]!.blocks[0]!.lang).toBe("python");
});

test("a retracted prose reply does not borrow the following reply's checked state", () => {
  const { doc: d, handle } = seedRetractedThenTyped({ text: "ship it", spans: [], kind: "task-list-item", checked: true });
  const shown = readThreads(d, { showDeleted: true }).find((t) => t.handle === handle)!;
  expect(shown.replies[0]!.blocks[0]!.kind).toBe("paragraph");
  expect(shown.replies[0]!.blocks[0]!.checked).toBeUndefined();
  expect(shown.replies[1]!.blocks[0]!).toMatchObject({ kind: "task-list-item", checked: true });
});

// The DEFAULT reading must be unchanged by any of this -- a tombstoned run never reaches the
// block loop at all when `showDeleted` is false, so only the live reply is read, with its own
// claims. This is the reading every surface takes today.
test("the default reading is untouched: only the live reply, wearing its own kind", () => {
  const { doc: d, handle } = seedRetractedThenTyped({ text: "x = 1", spans: [], kind: "code", lang: "python" });
  const thread = readThreads(d).find((t) => t.handle === handle)!;
  expect(thread.replies).toHaveLength(1);
  expect(thread.replies[0]!.blocks[0]!).toMatchObject({ kind: "code", lang: "python" });
});
