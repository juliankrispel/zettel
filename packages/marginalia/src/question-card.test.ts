import {
  addMark, apply, arrayStore, createAllocator, marker, offsetOf, parsePositionId, pid, requireIsland,
  serializePositionId, text, turnInto, tx, type Doc,
} from "@zettel/model";
import {
  buildComment, buildReplyRich, buildRetractReply, IN_REPLY_TO_MARK, readThreads,
  type Reply, type ReplyInputBlock,
} from "./comments.js";
import { questionCardOf, rulingsTargeting } from "./question-card.js";
import { describe, expect, test } from "vitest";

// Task 2 (margin-questions): questionCardOf, the pure fold that derives a question card's state
// (spec §4) from a thread turn and its branches. Fixtures mirror comments.test.ts's Task 1
// harness (buildReplyRich over a seeded comment thread), since the question/option/ruling block
// kinds this fold consumes were minted through that exact door.

const seedThread = (): { doc: Doc; handle: string } => {
  const alloc = createAllocator("seed");
  const base: Doc = {
    store: arrayStore([marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(4)[0]!, "body")]),
    markOps: [],
    unplaced: new Map(),
  };
  const built = buildComment(base, "seed", alloc, 1, 5);
  return { doc: apply(base, built.txn), handle: built.handle };
};

const q = (question: string): ReplyInputBlock => ({ kind: "question", text: question, spans: [] });
const opt = (optText: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text: optText, spans: [], ...(recommended ? { recommended: true } : {}) });
const ruling = (rulingText: string, ordinal: number): ReplyInputBlock =>
  ({ kind: "ruling", text: rulingText, spans: [], ordinal });

const thread = (doc: Doc, handle: string) => readThreads(doc, { showDeleted: true }).find((t) => t.handle === handle)!;
const lastReply = (doc: Doc, handle: string): Reply => {
  const t = thread(doc, handle);
  return t.replies[t.replies.length - 1]!;
};

// Test-only seam for the two hostile fixtures below, mirroring branches-fixture.ts's own
// `bodySlotOf`: resolve a thread's body slot the way `bodyDocOf` (comments.ts, not exported)
// resolves it, so a raw op can be minted directly on it -- the same route a hostile/corrupted
// write, or a forged claim from before this thread's own reply kinds existed, would take.
const bodySlotOf = (d: Doc, threadHandle: string): Doc =>
  requireIsland(d, parsePositionId(threadHandle)).island.slots["body"]!;

test("(a) a plain turn is not a question card: null", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const txn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, [{ text: "just a note", spans: [] }]);
  const doc = apply(seeded.doc, txn);
  const turn = lastReply(doc, seeded.handle);

  expect(questionCardOf(thread(doc, seeded.handle), turn)).toBeNull();
});

test("(b) an un-ruled question turn: options in order, recommended flagged, decided null", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  const doc = apply(seeded.doc, buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks));
  const turn = lastReply(doc, seeded.handle);

  const card = questionCardOf(thread(doc, seeded.handle), turn);
  expect(card).not.toBeNull();
  expect(card!.question).toBe("Ship now, or wait?");
  expect(card!.options).toEqual([
    { text: "Ship now", recommended: false },
    { text: "Wait", recommended: true },
  ]);
  expect(card!.decided).toBeNull();
});

test("(c) one ruling branched onto the turn decides it, quote matches the slate", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(doc, seeded.handle).handle;

  const rAlloc = createAllocator("ruler");
  doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Wait", 1)], turnHandle));

  const t = thread(doc, seeded.handle);
  const turn = t.replies.find((r) => r.handle === turnHandle)!;
  const card = questionCardOf(t, turn);

  expect(card!.decided).not.toBeNull();
  expect(card!.decided).toEqual({
    ordinal: 1,
    quote: "Wait",
    quoteMatchesSlate: true,
    by: "ruler",
    rulingHandle: lastReply(doc, seeded.handle).handle,
  });
});

// Two rulings whose ARRIVAL order (the order they are applied to this replica) is the OPPOSITE
// of their final SLOT order in the thread body — constructed via the same raw-splice mechanism
// `packages/model/src/rebase.test.ts`'s "coincident inserts" fixture and
// `packages/fuzz/src/delivery-order.test.ts` document: two transactions built from the SAME base
// doc target the SAME insertion anchor (both compute `positionCount(slot)` — the tail — from the
// identical pre-branch doc), so plain sequential `apply` (no rebase) is NOT commutative here:
// each splice inserts its content immediately after the shared anchor, so whichever transaction
// is applied SECOND lands closer to the anchor than the one applied first (ops.ts's
// `spliceRunsWith`; see packages/fuzz/src/delivery-order.test.ts's `rawDeliver` proof). Applying
// ruling A first and ruling B second therefore yields final slot order [B, A] — B arrived LAST
// but sits EARLIEST in the thread body's slot order, which is spec §4's decider, never arrival
// order. `rulingsTargeting`/`questionCardOf` must pick B.
test("(d) TWO rulings: the earliest in slot order wins, even though it arrived (was applied) second", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  const afterQuestion = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(afterQuestion, seeded.handle).handle;

  // Both built from the SAME base (`afterQuestion`) -- true concurrency, not one built atop the
  // other's result.
  const allocA = createAllocator("ruler-a");
  const txnA = buildReplyRich(afterQuestion, "ruler-a", allocA, seeded.handle, [ruling("Ship now", 0)], turnHandle);
  const allocB = createAllocator("ruler-b");
  const txnB = buildReplyRich(afterQuestion, "ruler-b", allocB, seeded.handle, [ruling("Wait", 1)], turnHandle);

  // Arrival order: A then B.
  const afterA = apply(afterQuestion, txnA);
  const afterBoth = apply(afterA, txnB);

  const t = thread(afterBoth, seeded.handle);
  const turn = t.replies.find((r) => r.handle === turnHandle)!;

  // Fixture sanity: confirm B really did land BEFORE A in `thread.replies` (slot order), i.e.
  // arrival order (A, B) truly contradicts slot order (B, A) -- otherwise this test would prove
  // nothing about which order the fold obeys.
  const rulingHandles = t.replies.filter((r) => r.blocks[0]?.kind === "ruling").map((r) => r.handle);
  expect(rulingHandles).toHaveLength(2);
  const bHandle = rulingHandles[0]!;
  const aHandle = rulingHandles[1]!;
  expect(t.replies.find((r) => r.handle === bHandle)!.author).toBe("ruler-b");
  expect(t.replies.find((r) => r.handle === aHandle)!.author).toBe("ruler-a");

  expect(rulingsTargeting(t, turn).map((r) => r.author)).toEqual(["ruler-b", "ruler-a"]);

  const card = questionCardOf(t, turn);
  expect(card!.decided!.by).toBe("ruler-b");
  expect(card!.decided!.ordinal).toBe(1);
  expect(card!.decided!.quote).toBe("Wait");
});

test("(e) a ruling whose quote no longer matches the slate at its ordinal: quoteMatchesSlate false, quote stays the ruling's own text", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(doc, seeded.handle).handle;

  // The ruling quotes text that ordinal 0's option no longer holds (the honest testimony case:
  // the slate has since changed under the recorded ordinal). The fold must render the ruling's
  // OWN quote, never re-resolve against the current slate.
  const rAlloc = createAllocator("ruler");
  doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Ship soon", 0)], turnHandle));

  const t = thread(doc, seeded.handle);
  const turn = t.replies.find((r) => r.handle === turnHandle)!;
  const card = questionCardOf(t, turn);

  expect(card!.decided!.ordinal).toBe(0);
  expect(card!.decided!.quote).toBe("Ship soon");           // the ruling's own text, never the slate's
  expect(card!.decided!.quoteMatchesSlate).toBe(false);
  expect(card!.options[0]!.text).toBe("Ship now");           // the slate itself is untouched
});

test("(f) a retracted ruling does not decide", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(doc, seeded.handle).handle;

  const rAlloc = createAllocator("ruler");
  doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Wait", 1)], turnHandle));
  const rulingHandle = lastReply(doc, seeded.handle).handle;

  const retractAlloc = createAllocator("ruler", 900);
  doc = apply(doc, buildRetractReply(doc, "ruler", retractAlloc, seeded.handle, rulingHandle));

  const t = thread(doc, seeded.handle); // showDeleted: true -- the retracted ruling row is still visible here
  const turn = t.replies.find((r) => r.handle === turnHandle)!;

  expect(rulingsTargeting(t, turn)).toEqual([]);
  const card = questionCardOf(t, turn);
  expect(card!.decided).toBeNull();
});

// Fix round (reviewer's Important, self-flagged in the original report): a ruling whose ordinal
// cannot be read must be quarantined out of the candidate set, never defaulted to option 0.
// Unreachable through `buildReplyRich` (validateReplyBlocks refuses every such shape), so this
// forges the block the way a hostile or corrupted write would -- a legal plain reply, branched
// onto the question turn, whose marker is then RE-TYPED to "ruling" via a raw `turnInto`, with
// no `ordinal` mark ever added.
test("(quarantine) a ruling with an unreadable (missing) ordinal does not decide; the NEXT valid ruling does", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(doc, seeded.handle).handle;

  // A legal plain reply, branched onto the question turn -- so far nothing a hostile write needed.
  const forgedAlloc = createAllocator("mallory");
  doc = apply(doc, buildReplyRich(doc, "mallory", forgedAlloc, seeded.handle, [{ text: "gotcha", spans: [] }], turnHandle));
  const forgedHandle = lastReply(doc, seeded.handle).handle;

  // Now the hostile part: force this marker's block type to "ruling" directly, bypassing
  // `blockKindMarks`'s pairing with an `ordinal` mark entirely.
  const slot = bodySlotOf(doc, seeded.handle);
  const path = [{ islandId: parsePositionId(seeded.handle), slotId: "body" }];
  const retype = turnInto(slot, parsePositionId(forgedHandle), "ruling", forgedAlloc.alloc(1)[0]!, path);
  doc = apply(doc, tx({ origin: "hostile-retype", agent: "mallory" }, retype));

  // A genuinely valid ruling, minted normally, branched onto the same turn AFTER the forged one.
  const rAlloc = createAllocator("ruler");
  doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Wait", 1)], turnHandle));

  const t = thread(doc, seeded.handle);
  const turn = t.replies.find((r) => r.handle === turnHandle)!;

  // Fixture sanity: the forged block really does read back as kind "ruling" with no ordinal.
  const forged = t.replies.find((r) => r.handle === forgedHandle)!;
  expect(forged.blocks[0]!.kind).toBe("ruling");
  expect(forged.blocks[0]!.ordinal).toBeUndefined();

  expect(rulingsTargeting(t, turn).map((r) => r.handle)).not.toContain(forgedHandle);
  const card = questionCardOf(t, turn);
  expect(card!.decided).not.toBeNull();
  expect(card!.decided!.by).toBe("ruler");        // the valid ruling decides, not a guessed option 0
  expect(card!.decided!.ordinal).toBe(1);
});

// Reviewer's Minor: pin `rulingsTargeting`'s `state === "resolved"` predicate directly, so a
// future loosening of it (e.g. accepting "missing") goes red. A ruling whose in-reply-to claim
// names a handle this thread NEVER held classifies as "missing" (comments.ts's `InReplyTo`,
// spec §4) -- constructed the same way `branches-fixture.ts`'s `mintRawInReplyTo` does, inlined
// here since that helper lives in the branches tests' own fixture module.
test("(g) a ruling whose reference is 'missing' (names no boundary this thread ever held) does not decide", () => {
  const seeded = seedThread();
  const qAlloc = createAllocator("asker");
  const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
  let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
  const turnHandle = lastReply(doc, seeded.handle).handle;

  // A valid ruling block, minted with NO in-reply-to at all (top-level).
  const rAlloc = createAllocator("ruler");
  doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Wait", 1)]));
  const rulingHandle = lastReply(doc, seeded.handle).handle;

  // A raw in-reply-to claim naming a handle this thread never held -- the "missing" state.
  const slot = bodySlotOf(doc, seeded.handle);
  const off = offsetOf(slot, parsePositionId(rulingHandle))!;
  const path = [{ islandId: parsePositionId(seeded.handle), slotId: "body" }];
  const bogus = serializePositionId(pid("nobody", 999));
  const forgedRef = addMark(slot, off, off + 1, IN_REPLY_TO_MARK, rAlloc.alloc(1)[0]!, bogus, path);
  doc = apply(doc, tx({ origin: "hostile-in-reply-to", agent: "ruler" }, forgedRef));

  const t = thread(doc, seeded.handle);
  const turn = t.replies.find((r) => r.handle === turnHandle)!;

  const forged = t.replies.find((r) => r.handle === rulingHandle)!;
  expect(forged.inReplyTo?.state).toBe("missing"); // fixture sanity

  expect(rulingsTargeting(t, turn)).toEqual([]);
  expect(questionCardOf(t, turn)!.decided).toBeNull();
});

describe("default reading (showDeleted omitted) agrees", () => {
  test("a retracted ruling still does not decide when the retracted row itself is hidden", () => {
    const seeded = seedThread();
    const qAlloc = createAllocator("asker");
    const blocks = [q("Ship now, or wait?"), opt("Ship now"), opt("Wait", true)];
    let doc = apply(seeded.doc, buildReplyRich(seeded.doc, "asker", qAlloc, seeded.handle, blocks));
    const turnHandle = lastReply(doc, seeded.handle).handle;

    const rAlloc = createAllocator("ruler");
    doc = apply(doc, buildReplyRich(doc, "ruler", rAlloc, seeded.handle, [ruling("Wait", 1)], turnHandle));
    const rulingHandle = lastReply(doc, seeded.handle).handle;

    const retractAlloc = createAllocator("ruler", 900);
    doc = apply(doc, buildRetractReply(doc, "ruler", retractAlloc, seeded.handle, rulingHandle));

    const t = readThreads(doc).find((th) => th.handle === seeded.handle)!; // default: showDeleted false
    const turn = t.replies.find((r) => r.handle === turnHandle)!;
    expect(questionCardOf(t, turn)!.decided).toBeNull();
  });
});
