import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
import { buildComment, buildReplyRich, readThreads, type ReplyInputBlock } from "./comments.js";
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
