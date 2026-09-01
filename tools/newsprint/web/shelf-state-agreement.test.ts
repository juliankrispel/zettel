import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
import { buildComment, buildReplyRich, readThreads, type ReplyInputBlock } from "@zettel/marginalia";
import { describe, expect, it } from "vitest";
import { conversationOf } from "../../zettel-cli/src/shelf-state.ts";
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
const fixtureWithAllFourShapes = (): { doc: Doc; viewer: string; handles: { a: string; b: string; c: string; d: string } } => {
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

  // (a) the viewer replies, then someone else answers -> owed, and yourTurn.
  doc = apply(doc, buildReplyRich(doc, VIEWER, createAllocator("a-julian"), opA.handle, [para("what should we do here?")]));
  doc = apply(doc, buildReplyRich(doc, OTHER, createAllocator("a-other"), opA.handle, [para("here's my answer")]));

  // (b) the viewer is only ever MENTIONED, as plain text -> owed, and yourTurn. This is the
  // shape the whole subset claim turns on: without it, `unansweredFor`'s involved clause never
  // fires and the "shelf says less" assertion is vacuous.
  doc = apply(doc, buildReplyRich(doc, OTHER, createAllocator("b-other"), opB.handle, [para("@julian what do you think")]));

  // (c) the viewer never touches this thread at all, someone else speaks -> yourTurn, but NOT
  // owed. This is what makes the subset claim non-vacuous: without it, openCount === owedCount
  // and "says less" proves nothing.
  doc = apply(doc, buildReplyRich(doc, OTHER, createAllocator("c-other"), opC.handle, [para("nothing to do with julian")]));

  // (d) the viewer spoke last -> neither owed nor yourTurn.
  doc = apply(doc, buildReplyRich(doc, OTHER, createAllocator("d-other"), opD.handle, [para("a question")]));
  doc = apply(doc, buildReplyRich(doc, VIEWER, createAllocator("d-julian"), opD.handle, [para("answered, done")]));

  return { doc, viewer: VIEWER, handles: { a: opA.handle, b: opB.handle, c: opC.handle, d: opD.handle } };
};

const threadByHandle = (doc: Doc, handle: string) => readThreads(doc).find((t) => t.handle === handle)!;

describe("the shelf and the page agree about whose turn it is", () => {
  it("every thread the shelf calls waiting is one summariseThread calls yourTurn", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();

    const owed = new Set(unansweredFor(doc, viewer).map((thread) => thread.thread));
    expect(owed.size).toBeGreaterThan(0); // a vacuous subset proves nothing

    for (const handle of owed) {
      const thread = threadByHandle(doc, handle);
      expect(summariseThread(thread, viewer).yourTurn, `${handle} is owed but not yourTurn`).toBe(true);
    }
  });

  it("and the shelf says LESS, which is the whole of ruling 1", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();
    const conversation = conversationOf(doc, viewer);
    // Shape (c) is open, is somebody else's turn, and is NOT owed by this viewer.
    expect(conversation.openCount).toBeGreaterThan(conversation.owedCount);
  });

  it("the counterpart named is the one who actually spoke last on an owed thread", () => {
    const { doc, viewer } = fixtureWithAllFourShapes();
    const conversation = conversationOf(doc, viewer);
    const owed = unansweredFor(doc, viewer);
    expect(conversation.counterpart).toBe(owed.at(-1)!.lastAuthor);
  });
});
