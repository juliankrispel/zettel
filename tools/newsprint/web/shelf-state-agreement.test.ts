import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
import { buildComment, buildRecordThread, buildReplyRich, readThreads, type ReplyInputBlock } from "@zettel/marginalia";
import { describe, expect, it } from "vitest";
import { conversationOf } from "../../zettel-cli/src/shelf-state.ts";
import { shelfStateFor } from "../../zettel-cli/src/shelf-state-kernel.ts";
import { summariseThread } from "./threads.ts";
import { unansweredFor } from "../../zettel-cli/src/unanswered.ts";

// §9's first gate, in the form ruling 1 gives it.
//
// THE SHELF'S WAITING SET IS A STRICT SUBSET OF THE CHIPS'. The shelf adds `unansweredFor`'s
// INVOLVED clause on top of the same last-live-turn fact; it may therefore say LESS than the
// prose anchors and the outline, and it may never say something they contradict. The defect this
// prevents is a second implementation of "whose turn is it" drifting from the one the page uses.
//
// Build the fixture with the repo's existing doc builders -- see documents-pane.test.ts and
// pane.test.ts for the helper this suite already uses to mint a Doc with threads. The fixture
// MUST contain all four shapes or the subset claim is vacuous:
//   (a) a thread the viewer replied in, answered by someone else   -> owed, and yourTurn
//   (b) a thread the viewer is MENTIONED in, answered by someone else -> owed, and yourTurn
//   (c) a thread the viewer has never touched, answered by someone else -> NOT owed, but yourTurn
//   (d) a thread the viewer spoke last in                          -> neither

const VIEWER = "julian";
const OTHER = "advisor/claude";

const para = (thisText: string): ReplyInputBlock => ({ kind: "paragraph", text: thisText, spans: [] });

/**
 * A single record carrying all four shapes the gate needs. Follows `packages/marginalia/src/
 * comments.test.ts`'s `seedThread` pattern: one base Doc, then one `buildComment` per thread
 * (unplaced islands anchored over the same seeded span -- the anchor's location is not what
 * these tests are about), then one `buildReplyRich` per turn, threaded through `apply`.
 */
const fixtureWithAllShapes = (): { doc: Doc; viewer: string; handles: { a: string; b: string; c: string; d: string; e: string; f: string } } => {
  const seedAlloc = createAllocator("seed");
  const base: Doc = {
    store: arrayStore([marker(seedAlloc.alloc(1)[0]!, "paragraph"), text(seedAlloc.alloc(4)[0]!, "body")]),
    markOps: [],
    unplaced: new Map(),
  };

  const openThread = (doc: Doc): { doc: Doc; handle: string } => {
    const opened = buildComment(doc, "seed", seedAlloc, 1, 5);
    return { doc: apply(doc, opened.txn), handle: opened.handle };
  };

  let doc = base;
  const opA = openThread(doc); doc = opA.doc;
  const opB = openThread(doc); doc = opB.doc;
  const opC = openThread(doc); doc = opC.doc;
  const opD = openThread(doc); doc = opD.doc;

  // FIX ROUND 1, FINDING 1's ROOT CAUSE: `Reply.author` is `r.id.agent` (comments.ts:1508) --
  // the agent baked into the reply MARKER's position id by whichever `Allocator` minted it, NOT
  // the `agent` argument `buildReplyRich` is handed (that only stamps the transaction's `meta`).
  // The original fixture minted every reply through a distinct throwaway allocator name
  // (`createAllocator("a-julian")`, `createAllocator("d-julian")`, ...), so none of them were
  // ever actually authored "julian" or "advisor/claude" -- every reply's real author was one of
  // those synthetic seed strings, `involved`'s `reply.author === seat` never matched anything,
  // and shape (d)'s "the viewer spoke last" guard (`last.author === seat`) never fired either.
  // ONE allocator per real identity, reused across every shape, is what makes the fixture's
  // prose match what it actually builds: each is a single monotonic counter for that agent, and
  // reusing it across threads is exactly how one seat's writes accumulate in a real record.
  const viewerAlloc = createAllocator(VIEWER);
  const otherAlloc = createAllocator(OTHER);

  // (a) the viewer replies, then someone else answers -> owed, and yourTurn.
  doc = apply(doc, buildReplyRich(doc, VIEWER, viewerAlloc, opA.handle, [para("what should we do here?")]));
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opA.handle, [para("here's my answer")]));

  // (b) the viewer is only ever MENTIONED, as plain text -> owed, and yourTurn. This is the
  // shape the whole subset claim turns on: without it, `unansweredFor`'s involved clause never
  // fires and the "shelf says less" assertion is vacuous.
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opB.handle, [para("@julian what do you think")]));

  // (c) the viewer never touches this thread at all, someone else speaks -> yourTurn, but NOT
  // owed. This is what makes the subset claim non-vacuous: without it, openCount === owedCount
  // and "says less" proves nothing.
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opC.handle, [para("nothing to do with julian")]));

  // (d) the viewer spoke last -> neither owed nor yourTurn.
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opD.handle, [para("a question")]));
  doc = apply(doc, buildReplyRich(doc, VIEWER, viewerAlloc, opD.handle, [para("answered, done")]));

  // (e) a RECORD-scoped thread; the other seat speaks last and MENTIONS the viewer -> owed, yourTurn.
  const opE = buildRecordThread(doc, "seed", seedAlloc); doc = apply(doc, opE.txn);
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opE.handle, [para("@julian for the whole record")]));
  // (f) a RECORD-scoped thread; the other seat speaks last and mentions NOBODY -> yourTurn, NOT owed.
  const opF = buildRecordThread(doc, "seed", seedAlloc); doc = apply(doc, opF.txn);
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opF.handle, [para("a note to the record")]));

  return { doc, viewer: VIEWER, handles: { a: opA.handle, b: opB.handle, c: opC.handle, d: opD.handle, e: opE.handle, f: opF.handle } };
};

const threadByHandle = (doc: Doc, handle: string) => readThreads(doc).find((t) => t.handle === handle)!;

describe("the shelf and the page agree about whose turn it is", () => {
  it("every thread the shelf calls waiting is one summariseThread calls yourTurn", () => {
    const { doc, viewer, handles } = fixtureWithAllShapes();

    const owed = new Set(unansweredFor(doc, viewer).map((thread) => thread.thread));
    expect(owed.size).toBeGreaterThan(0); // a vacuous subset proves nothing

    for (const handle of owed) {
      const thread = threadByHandle(doc, handle);
      expect(summariseThread(thread, viewer).yourTurn, `${handle} is owed but not yourTurn`).toBe(true);
    }

    // THE CLAUSE THAT RULING 1 TURNS ON, GATED BY NAME. Shape (c) is open, somebody else spoke
    // last, and this viewer is neither a replier nor mentioned in it -- so `yourTurn` is true for
    // it while `owed` must NOT contain it. The two assertions above cannot catch the loss of the
    // involved clause: `unansweredFor`'s baseline filter (`last.author !== seat`) is exactly
    // `summariseThread`'s `yourTurn` condition, so a subset test compared against that same
    // baseline stays green no matter how wide `owed` grows -- and `openCount > owedCount`
    // (the next test) survives on shape (d) alone, 4 > 3, whether or not (c) leaks in. This is
    // the one assertion that goes red if `unansweredFor` ever stops narrowing by involvement.
    expect(owed.has(handles.c), "shape (c) was never replied to or mentioned -- it must not be owed").toBe(false);
    expect(summariseThread(threadByHandle(doc, handles.c), viewer).yourTurn, "but it IS somebody else's turn").toBe(true);
  });

  it("and the shelf says LESS, which is the whole of ruling 1", () => {
    const { doc, viewer } = fixtureWithAllShapes();
    const conversation = conversationOf(doc, viewer);
    // Shape (c) is open, is somebody else's turn, and is NOT owed by this viewer.
    expect(conversation.openCount).toBeGreaterThan(conversation.owedCount);
  });

  it("the counterpart named is the one who actually spoke last on an owed thread", () => {
    const { doc, viewer } = fixtureWithAllShapes();
    const conversation = conversationOf(doc, viewer);
    const owed = unansweredFor(doc, viewer);
    expect(conversation.counterpart).toBe(owed.at(-1)!.lastAuthor);
  });

  it("G15: a record-scoped mention is owed by construction, a record-scoped note to nobody is not, and the BAND agrees", () => {
    const { doc, viewer, handles } = fixtureWithAllShapes();
    const owed = new Set(unansweredFor(doc, viewer).map((t) => t.thread));
    expect(owed.has(handles.e), "(e) mentions the viewer in a record thread -- owed").toBe(true);
    expect(owed.has(handles.f), "(f) mentions nobody -- scope does not widen involvement").toBe(false);
    expect(summariseThread(threadByHandle(doc, handles.e), viewer).yourTurn).toBe(true);
    expect(summariseThread(threadByHandle(doc, handles.f), viewer).yourTurn).toBe(true);
    expect(unansweredFor(doc, viewer).find((t) => t.thread === handles.e)!.scope).toBe("record");

    // A SECOND record whose ONLY thread is (e): the band lights with no anchored thread anywhere.
    const seed2 = createAllocator("seed2");
    let only: Doc = { store: arrayStore([marker(seed2.alloc(1)[0]!, "paragraph"), text(seed2.alloc(4)[0]!, "body")]), markOps: [], unplaced: new Map() };
    const rec = buildRecordThread(only, "seed2", seed2); only = apply(only, rec.txn);
    only = apply(only, buildReplyRich(only, OTHER, createAllocator(OTHER, 500), rec.handle, [para("@julian please")]));
    const conversation = conversationOf(only, viewer);
    expect(conversation).toEqual({ owedCount: 1, counterpart: OTHER, counterparts: 1, openCount: 1 });
    expect(shelfStateFor({ conversation, seatsHere: [], now: Date.now() }))
      .toEqual({ rule: "owed", count: 1, counterpart: OTHER, others: 0 });
  });
});
