// @vitest-environment jsdom
// tools/newsprint/web/margin-tap.test.ts
//
// TASK 9 (margin-questions spec §3/§4/§9): `writer.ruleMargin` -- the tap's write, through the
// SAME one write door (writes.ts's six-step shape) every other verb follows, mirrored on
// `writes.test.ts`/`question-tap.test.ts`'s own fixture pattern (a per-call counting allocator
// seeded from the ledger's own txn file names, a REAL `Client` seeded via committed
// transactions, a boundary that renders immediately). Lives in its own file rather than
// writes.test.ts because `writer.rule` (the body card's own tap-write) already keeps its tests
// apart in question-tap.test.ts -- same convention, margin's own tap.
//
// This file also carries the Task 9 CARRY-FORWARD fix (binding ruling from Task 6): the pane's
// turn-editor save path (main.ts:1532) used to catch only `MintRefusedError`, so the freeze's
// refusal (buildEditReply, comments.ts -- now `RulingRefusedError`, was a bare `Error`) rethrew
// UNCAUGHT past it. The "COMPOSED" tests below mirror main.ts's exact catch shape for both call
// sites (the tap's click handler, and the turn-editor's save handler) -- the same style
// question-tap.test.ts's own "COMPOSED" test uses to prove production wiring, not just the
// writer in isolation.
import { test, expect } from "vitest";
import { doc, marker, pid, serialize, type Allocator } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { isBodyBlock, questionCardOf, readThreads, RulingRefusedError, type ReplyInputBlock } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import { nextCounterFor } from "@zettel/collaboration";
import { createWriter, MintRefusedError, type Writer } from "./writes.ts";
import { createPeerRenderBoundary, type PeerRenderBoundary } from "./boundary-render.ts";

registerCommentIsland();

// ---- Fixture, mirroring writes.test.ts's own (see that file's header for why each piece is
// shaped the way it is: file-backed seeding for `nextCounterFor`, an immediate-render boundary,
// etc.) --------------------------------------------------------------------------------------

const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

const seedRecord = (prose: string): Client => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, prose, "test", 1_785_000_000_000);
  return client;
};

const mountSeeded = (client: Client): ReturnType<typeof createEditor> => {
  const root = document.createElement("div");
  document.body.append(root);
  return createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);
};

const immediateBoundary = (editor: ReturnType<typeof createEditor>, client: Client): PeerRenderBoundary =>
  createPeerRenderBoundary({
    pendingLocalEdits: () => 0,
    composing: () => false,
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });

const writerOver = (
  client: Client, editor: ReturnType<typeof createEditor>,
  post: (f: { name: string; json: string }) => void = () => {},
): Writer =>
  createWriter({
    editorReady: () => true,
    client, editor, post,
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    mentionableSeats: () => [],
  });

const q = (text: string): ReplyInputBlock => ({ kind: "question", text, spans: [] });
const opt = (text: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text, spans: [], ...(recommended ? { recommended: true } : {}) });

/**
 * A margin question turn, posed by `cc/asker` -- via a SEPARATE `Client` under that seat, its
 * writes folded into `client`'s own doc through `Client.integrate` (the SAME mechanism a live
 * peer arrival uses in production, main.ts's `client.integrate(fresh)`), never a direct doc
 * splice. `asker`'s own base is `client`'s CURRENT doc serialized, so its comment/replyBlocks
 * ops resolve against the identical shared position ids `client`'s own doc already holds -- a
 * different seat than the ruler, deliberately, so `turn.author` (the asker spec §4 reads) is
 * provably not just whichever seat happens to be minting the ruling. Returns the thread handle
 * and the question turn's own handle, read back the way the fold does.
 */
const seedQuestionThread = (
  client: Client, options: readonly string[], recommended?: number,
): { thread: string; question: string } => {
  const asker = new Client("cc/asker", serialize(client.doc));
  const commentHandle = asker.comment(1, 7, "test/fixture", 1).handle;
  asker.replyBlocks(commentHandle, [
    q("Ship it now, or wait?"),
    ...options.map((text, i) => opt(text, i === recommended)),
  ], "test/fixture", 2);
  client.integrate(asker.files());
  const thread = readThreads(client.doc)[0]!;
  const turn = thread.replies.find((r) => r.blocks[0]?.kind === "question")!;
  return { thread: thread.handle, question: turn.handle };
};

test("writer.ruleMargin mints a branched ruling turn: correct door, correct blocks, decided fold, asker summoned", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: { name: string; json: string }[] = [];
  const writer = writerOver(client, editor, (f) => posted.push(f));

  const { thread, question } = seedQuestionThread(client, ["Ship now", "Wait a week"], 1);
  posted.length = 0;

  writer.ruleMargin(thread, question, 1);

  expect(posted.length, "the ruling reached the wire").toBe(1);
  const threadRow = readThreads(client.doc).find((t) => t.handle === thread)!;
  const questionTurn = threadRow.replies.find((r) => r.handle === question)!;
  const ruling = threadRow.replies.find((r) => r.blocks[0]?.kind === "ruling")!;

  expect(ruling.inReplyTo?.state).toBe("resolved");
  expect(ruling.inReplyTo?.value, "branched onto the question turn (in-reply-to)").toBe(question);
  expect(ruling.blocks[0]!.ordinal).toBe(1);
  expect(ruling.blocks[0]!.text, "the option's text, as read now").toBe("Wait a week");
  expect(ruling.blocks[0]!.objects?.map((o) => o.seat), "the ruling summons the asker").toEqual(["cc/asker"]);

  // The door on the wire, not just the shape -- spec §3: "the door is editor/ruling (Global
  // Constraints), not rule/mcp".
  const envelope = JSON.parse(posted[0]!.json) as { meta?: { door?: string } };
  expect(envelope.meta?.door).toBe("editor/ruling");

  const card = questionCardOf(threadRow, questionTurn)!;
  expect(card.decided, "the fold shows the card decided").not.toBeNull();
  expect(card.decided!.ordinal).toBe(1);
  expect(card.decided!.quote).toBe("Wait a week");
  expect(card.decided!.quoteMatchesSlate).toBe(true);
  editor.destroy();
});

test("writer.ruleMargin refuses an out-of-range ordinal with RulingRefusedError, mints nothing", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: unknown[] = [];
  const writer = writerOver(client, editor, (f) => posted.push(f));
  const { thread, question } = seedQuestionThread(client, ["Ship now", "Wait a week"]);

  expect(() => writer.ruleMargin(thread, question, 5)).toThrow(RulingRefusedError);
  expect(posted.length, "the refusal mints nothing").toBe(0);
  editor.destroy();
});

test("writer.ruleMargin refuses a second ruling on an already-decided question with RulingRefusedError", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = writerOver(client, editor);
  const { thread, question } = seedQuestionThread(client, ["Ship now", "Wait a week"]);

  writer.ruleMargin(thread, question, 0);
  expect(() => writer.ruleMargin(thread, question, 1)).toThrow(RulingRefusedError);
  editor.destroy();
});

// ---- COMPOSED: mirrors main.ts's exact catch shapes, proving no exception escapes either call
// site (question-tap.test.ts's own "COMPOSED" test is the model for this style) -------------

test("COMPOSED: the pane's click-delegation catch shape surfaces a stale-tap refusal without throwing", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = writerOver(client, editor);
  const { thread, question } = seedQuestionThread(client, ["Ship now", "Wait a week"]);
  writer.ruleMargin(thread, question, 0); // decided already -- a second tap is now stale

  let refusalMessage: string | undefined;
  // main.ts's `$("pane").addEventListener("click", ...)` catch, verbatim shape.
  expect(() => {
    try {
      writer.ruleMargin(thread, question, 1);
    } catch (err) {
      if (err instanceof MintRefusedError) { refusalMessage = "mint refused"; return; }
      if (err instanceof RulingRefusedError) { refusalMessage = err.message; return; }
      throw err;
    }
  }).not.toThrow();

  expect(refusalMessage).toMatch(/this question was decided/);
  editor.destroy();
});

test("COMPOSED: the turn-editor's save catch shape surfaces the freeze without throwing (Task 9 carry-forward)", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = writerOver(client, editor);
  const { thread, question } = seedQuestionThread(client, ["Ship now", "Wait a week"]);
  writer.ruleMargin(thread, question, 0); // the question turn is now RULED -- edits must freeze

  let refusalMessage: string | undefined;
  let paintedAfterSave = false;
  // main.ts's `mountTurnEditor({ onSave })` catch, verbatim shape (the Task 9 fix).
  const onSave = (handle: string, blocks: readonly ReplyInputBlock[]): void => {
    try {
      writer.editReplyBlocks(thread, handle, blocks);
      paintedAfterSave = true; // stands in for `paintPane()` -- must NOT run on a refusal
    } catch (err) {
      if (err instanceof MintRefusedError) { refusalMessage = "mint refused"; return; }
      if (err instanceof RulingRefusedError) { refusalMessage = err.message; return; }
      throw err;
    }
  };

  const before = readThreads(client.doc).find((t) => t.handle === thread)!;
  const questionTurn = before.replies.find((r) => r.handle === question)!;
  expect(() => onSave(question, [
    { kind: "question", text: "Ship it now, or wait? (edited)", spans: [] },
    ...questionTurn.blocks.slice(1).map((b) => ({ kind: b.kind, text: b.text, spans: [], ...(b.recommended ? { recommended: true } : {}) })),
  ])).not.toThrow();

  expect(refusalMessage, "the freeze's own refusal, not the generic composition one").toMatch(
    /this question was ruled/,
  );
  expect(paintedAfterSave, "no write, no repaint -- the refusal short-circuited before either").toBe(false);
  const after = readThreads(client.doc).find((t) => t.handle === thread)!.replies.find((r) => r.handle === question)!;
  expect(after.blocks[0]!.text, "the question turn's slate is unchanged").toBe("Ship it now, or wait?");
  editor.destroy();
});
