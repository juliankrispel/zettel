import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
import { buildComment, buildEditReply, buildReplyRich, readThreads, type ReplyInputBlock } from "./comments.js";
import { describe, expect, test } from "vitest";

// Task 1 (margin-questions): three new reply-block kinds — question, option, ruling — plus
// the two block-level fields they carry (`recommended` on option, `ordinal` on ruling).
// Mirrors structured-reply.test.ts's fixture (the canonical reply builder's own harness), not
// question-ruling.test.ts's — that file drives a DIFFERENT builder (buildQuestionRuling, the
// tap-mints-a-ruling flow), while this task is squarely about buildReplyRich's block vocabulary.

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

const q: ReplyInputBlock = { kind: "question", text: "Ship now, or wait?", spans: [] };
const opt = (optText: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text: optText, spans: [], ...(recommended ? { recommended: true } : {}) });

test("a question turn round-trips: kinds, recommended, and ordinal survive to the reading", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const blocks: readonly ReplyInputBlock[] = [q, opt("Ship now"), opt("Wait", true)];

  const txn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks);
  const after = apply(seeded.doc, txn);

  const thread = readThreads(after).find((t) => t.handle === seeded.handle)!;
  expect(thread.replies).toHaveLength(1);
  const turn = thread.replies[0]!;
  expect(turn.blocks).toHaveLength(3);

  expect(turn.blocks[0]!.kind).toBe("question");
  expect(turn.blocks[0]!.text).toBe("Ship now, or wait?");

  expect(turn.blocks[1]!.kind).toBe("option");
  expect(turn.blocks[1]!.text).toBe("Ship now");
  expect(turn.blocks[1]!.recommended).toBeUndefined();

  expect(turn.blocks[2]!.kind).toBe("option");
  expect(turn.blocks[2]!.text).toBe("Wait");
  expect(turn.blocks[2]!.recommended).toBe(true);
});

test("a ruling block round-trips its ordinal and quote", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const blocks: readonly ReplyInputBlock[] = [{ kind: "ruling", text: "Wait", spans: [], ordinal: 1 }];

  const txn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks);
  const after = apply(seeded.doc, txn);

  const thread = readThreads(after).find((t) => t.handle === seeded.handle)!;
  expect(thread.replies).toHaveLength(1);
  const turn = thread.replies[0]!;
  expect(turn.blocks).toHaveLength(1);
  expect(turn.blocks[0]!.kind).toBe("ruling");
  expect(turn.blocks[0]!.ordinal).toBe(1);
  expect(turn.blocks[0]!.text).toBe("Wait");
});

const rulingBlock = (rulingText: string, ordinal: number): ReplyInputBlock =>
  ({ kind: "ruling", text: rulingText, spans: [], ordinal });
const para = (paraText: string): ReplyInputBlock => ({ text: paraText, spans: [] });

// Task 6 (spec §4, "a ruled question freezes"): buildEditReply refuses to edit a question turn
// once a live ruling targets it, at the builder, so every door — editReplyMarkdown/editReplyBlocks
// (packages/collaboration/src/client-core.ts), `zettel_edit_reply` (tools/zettel-cli/src/
// mcp-tools.ts, which calls `Client.editReplyMarkdown` -> `editReplyBlocks` -> this builder), and
// the pane's turn editor (tools/newsprint/web/main.ts:1535's `writer.editReplyBlocks` call, wired
// from turn-editor.ts's `onSave` — see writes.ts:278's `editReplyBlocks` -> `client.editReplyBlocks`
// -> `buildEditReply`) — inherit the refusal for free, by construction, rather than each needing
// its own check.
describe("the freeze: a ruled question turn refuses edits", () => {
  test("(a) an UN-ruled question turn still edits freely", () => {
    const seeded = seedThread();
    const alloc = createAllocator("writer");
    const askTxn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, [q, opt("Ship now"), opt("Wait", true)]);
    const afterAsk = apply(seeded.doc, askTxn);
    const turn = readThreads(afterAsk).find((t) => t.handle === seeded.handle)!.replies[0]!;

    const editTxn = buildEditReply(afterAsk, "writer", alloc, seeded.handle, turn.handle, [q, opt("Ship today"), opt("Wait", true)]);
    const afterEdit = apply(afterAsk, editTxn);

    const edited = readThreads(afterEdit).find((t) => t.handle === seeded.handle)!.replies[0]!;
    expect(edited.blocks[1]!.text).toBe("Ship today");
  });

  test("(b) a ruled question turn refuses, naming the ruling's handle — exact sentence", () => {
    const seeded = seedThread();
    const alloc = createAllocator("writer");
    const askTxn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, [q, opt("Ship now"), opt("Wait", true)]);
    const afterAsk = apply(seeded.doc, askTxn);
    const turn = readThreads(afterAsk).find((t) => t.handle === seeded.handle)!.replies[0]!;

    const rulerAlloc = createAllocator("ruler");
    const ruleTxn = buildReplyRich(afterAsk, "ruler", rulerAlloc, seeded.handle, [rulingBlock("Wait", 1)], turn.handle);
    const afterRule = apply(afterAsk, ruleTxn);
    const ruling = readThreads(afterRule).find((t) => t.handle === seeded.handle)!.replies[1]!;
    expect(ruling.blocks[0]!.kind).toBe("ruling");

    expect(() => buildEditReply(afterRule, "writer", alloc, seeded.handle, turn.handle, [q, opt("Ship today"), opt("Wait", true)]))
      .toThrow(
        `edit-reply: this question was ruled (${ruling.handle}); a ruled slate is frozen — ` +
        "reply with dissent instead. Nothing was written.",
      );
    // Whole-write refusal: nothing minted, the doc is untouched by the throwing call.
    expect(readThreads(afterRule).find((t) => t.handle === seeded.handle)!.replies).toHaveLength(2);
  });

  test("(c) a NON-question turn in the same thread still edits freely, even once the question is ruled", () => {
    const seeded = seedThread();
    const alloc = createAllocator("writer");
    const askTxn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, [q, opt("Ship now"), opt("Wait", true)]);
    const afterAsk = apply(seeded.doc, askTxn);
    const askedThread = readThreads(afterAsk).find((t) => t.handle === seeded.handle)!;
    const turn = askedThread.replies[0]!;

    const chatAlloc = createAllocator("chatter");
    const chatTxn = buildReplyRich(afterAsk, "chatter", chatAlloc, seeded.handle, [para("just chatting")]);
    const afterChat = apply(afterAsk, chatTxn);
    const chatTurn = readThreads(afterChat).find((t) => t.handle === seeded.handle)!.replies[1]!;
    expect(chatTurn.blocks[0]!.kind).toBe("paragraph");

    const rulerAlloc = createAllocator("ruler");
    const ruleTxn = buildReplyRich(afterChat, "ruler", rulerAlloc, seeded.handle, [rulingBlock("Wait", 1)], turn.handle);
    const afterRule = apply(afterChat, ruleTxn);

    const editTxn = buildEditReply(afterRule, "chatter", chatAlloc, seeded.handle, chatTurn.handle, [para("edited chat")]);
    const afterEdit = apply(afterRule, editTxn);

    const edited = readThreads(afterEdit).find((t) => t.handle === seeded.handle)!.replies
      .find((r) => r.handle === chatTurn.handle)!;
    expect(edited.blocks[0]!.text).toBe("edited chat");
  });

  // Fix round 1, Important finding: `readThreads(doc)` is a full `materialize(doc)` +
  // whole-record `doc.store.runs()` fold. Paying it unconditionally on every `buildEditReply`
  // call — including edits that touch neither a question turn nor a ruled one — is real added
  // per-edit cost with nothing to show for it. The fix gates the fold behind a cheap
  // `blockTypeAt` read of the TARGET reply's own first-block kind (over `body`, the thread's own
  // slot doc — a different store object from the record-level `doc` this test spies on).
  //
  // A duration assertion would be flaky and hard to size honestly (this fixture's whole record is
  // tiny either way), so this instead counts calls to the RECORD-LEVEL `doc.store.runs` — the
  // exact method `readThreads` calls (directly, and again inside `materialize`) and the one no
  // non-question edit should ever reach, because `bodyDocOf`/`replyBlockRange`/`blockTypeAt` all
  // work over `body`'s own store (a distinct object) or `doc.unplaced` (an O(1) map lookup;
  // `seedThread`'s `buildComment` mints the thread UNPLACED, per its own doc comment). The spy
  // wraps a spread copy of `doc.store` (the real store is `Object.freeze`d) rather than any
  // production code, so nothing under test is contorted to make this observable.
  test("(d) short-circuit: a NON-question edit never pays the readThreads/materialize record-wide fold", () => {
    const seeded = seedThread();
    const alloc = createAllocator("writer");
    const chatTxn = buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, [para("just chatting")]);
    const afterChat = apply(seeded.doc, chatTxn);
    const turn = readThreads(afterChat).find((t) => t.handle === seeded.handle)!.replies[0]!;
    expect(turn.blocks[0]!.kind).toBe("paragraph");

    let nonQuestionRunsCalls = 0;
    const spiedNonQuestionDoc: Doc = {
      ...afterChat,
      store: { ...afterChat.store, runs: () => { nonQuestionRunsCalls++; return afterChat.store.runs(); } },
    };
    buildEditReply(spiedNonQuestionDoc, "writer", alloc, seeded.handle, turn.handle, [para("edited chat")]);
    expect(nonQuestionRunsCalls, "a non-question edit must not call the record-level doc.store.runs at all").toBe(0);

    // Positive control, over the SAME spying technique: a QUESTION-turn edit legitimately DOES
    // pay the fold (it has to, to find any ruling), so the spy above intercepting real calls —
    // not sitting inert — is proven by seeing it fire here.
    const seeded2 = seedThread();
    const alloc2 = createAllocator("writer2");
    const askTxn = buildReplyRich(seeded2.doc, "writer2", alloc2, seeded2.handle, [q, opt("Ship now"), opt("Wait", true)]);
    const afterAsk = apply(seeded2.doc, askTxn);
    const qTurn = readThreads(afterAsk).find((t) => t.handle === seeded2.handle)!.replies[0]!;

    let questionRunsCalls = 0;
    const spiedQuestionDoc: Doc = {
      ...afterAsk,
      store: { ...afterAsk.store, runs: () => { questionRunsCalls++; return afterAsk.store.runs(); } },
    };
    buildEditReply(spiedQuestionDoc, "writer2", alloc2, seeded2.handle, qTurn.handle, [q, opt("Ship today"), opt("Wait", true)]);
    expect(questionRunsCalls, "an un-ruled QUESTION turn's edit DOES pay the fold — proves the spy is live, not inert").toBeGreaterThan(0);
  });
});

describe("shape refusals mint nothing", () => {
  test.each<[readonly ReplyInputBlock[], RegExp]>([
    [[opt("orphan")], /an option block needs a question block above it/],
    [[q, opt("a"), q, opt("b")], /one question per turn/],
    [[q], /a question offers at least two options/],
    [[q, opt("a", true), opt("b", true)], /at most one option is recommended/],
    [[{ kind: "ruling", text: "x", spans: [] }], /a ruling names its option by ordinal/],
    [[q, opt("a"), opt("b"), { kind: "ruling", text: "x", spans: [], ordinal: 0 }], /a ruling is its own turn/],
  ])("case %#", (blocks, refusal) => {
    const seeded = seedThread();
    const alloc = createAllocator("writer");

    expect(() => buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks)).toThrow(refusal);
    // Whole-write refusal: validation runs BEFORE the first durable id is minted.
    expect(alloc.alloc(1)[0]).toEqual({ agent: "writer", counter: 0 });
    // And the doc itself holds no new reply — `seeded.doc` was never touched by the throwing call.
    const thread = readThreads(seeded.doc).find((t) => t.handle === seeded.handle)!;
    expect(thread.replies).toHaveLength(0);
  });
});

// ONE READING PER DOC VERSION. Every keystroke makes a new doc, and the reading page asks several
// modules the same question about it; on `docs/margin.zettel` (464 transactions, 31 conversations)
// each ask cost 56ms, and 0.113.0 added two more per render. Identity is the gate: a second read of
// the SAME doc hands back the same Thread objects, which only a cache can do. A new version must
// not reuse them, and the array handed out is a copy, so a caller sorting it cannot poison it.
test("threads are read once per doc version, and a new version is read again", () => {
  const seeded = seedThread();
  const first = readThreads(seeded.doc);
  const second = readThreads(seeded.doc);
  expect(first.length).toBe(1);
  expect(second[0]).toBe(first[0]);
  expect(second).not.toBe(first);
  expect(readThreads(seeded.doc, { showDeleted: true })[0]).not.toBe(first[0]);
  const alloc = createAllocator("later");
  const later = apply(seeded.doc, buildComment(seeded.doc, "later", alloc, 1, 3).txn);
  const afterwards = readThreads(later);
  expect(afterwards.length).toBe(2);
  expect(afterwards.some((thread) => thread === first[0])).toBe(false);
});
