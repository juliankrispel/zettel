import { test } from "vitest";
import assert from "node:assert/strict";
import { serialize } from "@zettel/model";
import { corpus } from "./corpus.ts";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "./client-core.ts";
import { loadDoc, type TxnFile } from "./doc-dir.ts";
import { readThreads, questionCardOf, type ReplyInputBlock } from "@zettel/marginalia";

registerCommentIsland();

// Spec gate 6 (margin-questions design §4, §7): the crossed-writes law, landed BEFORE any
// renderer exists so the fold (Task 2) is pinned against the merge, deterministically, rather
// than against a UI that does not exist yet.
//
// The scene: a question turn is still UN-RULED on host A's door when host A edits it (legal --
// the freeze only refuses editing a RULED question turn, and this turn is not ruled on A's own
// replica at write time) while, concurrently, host B rules an ordinal on the SAME still-un-ruled
// turn as B's own replica sees it (also legal at B's door). Neither door misbehaves; nothing
// stops cross-host concurrency. Set union lands both writes, and the record now holds an ordinal
// aimed at a slate that changed under it. The law: the decided paint renders from the RULING'S
// OWN quoted text always (never a silent re-resolution against the edited slate), the honesty
// flag says the quote no longer matches, and this reading is byte-identical no matter which
// write a given replica happened to receive first.

const BASE = corpus("hello-paragraph"); // "Hello world paragraph here."

const q = (text: string): ReplyInputBlock => ({ kind: "question", text, spans: [] });
const opt = (text: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text, spans: [], ...(recommended ? { recommended: true } : {}) });
const ruling = (text: string, ordinal: number): ReplyInputBlock =>
  ({ kind: "ruling", text, spans: [], ordinal });

// Seed one base doc with a thread carrying an un-ruled question turn (asker mints both the
// thread and the turn) -- the common ancestor both hosts fork from.
const seedQuestionTurn = (): { seedFiles: readonly TxnFile[]; threadHandle: string; turnHandle: string } => {
  const asker = new Client("asker", BASE, []);
  const { handle: threadHandle } = asker.comment(1, 6, "asker", 1000);
  asker.replyBlocks(
    threadHandle,
    [q("Ship now, or wait a week?"), opt("Ship now"), opt("Wait a week")],
    "asker", 1001,
  );
  const turnHandle = readThreads(asker.doc).find((t) => t.handle === threadHandle)!.replies[0]!.handle;
  return { seedFiles: asker.files(), threadHandle, turnHandle };
};

test("crossed edit-and-ruling reads as testimony, byte-identical in both arrival orders", () => {
  const { seedFiles, threadHandle, turnHandle } = seedQuestionTurn();

  // Host A: the asker's OWN seat, on a second host/replica (spec §4: "one seat edits a
  // still-un-ruled question turn ON ITS HOST"), still-un-ruled on A's own door (A has never seen
  // B's ruling), so the edit is legal. Edits option 1 ("Wait a week" -> "Wait a month"), keeping
  // the question and option 0 as-is.
  //
  // Deliberately the SAME agent as the turn's author, not a third identity: `buildEditReply`
  // mints its continuation markers under the CALLING allocator's agent, and a cross-SEAT edit
  // that grows a reply past one block is a separately pinned, out-of-scope limit
  // (marginalia/edit-reply.test.ts's "KNOWN LIMIT: a cross-seat edit ... splits it"). Using the
  // author's own seat here keeps this fixture aimed at spec gate 6's law -- concurrency across
  // hosts, not that unrelated segmentation limit.
  const hostA = new Client("asker", BASE, seedFiles);
  const editFile = hostA.editReplyBlocks(
    threadHandle, turnHandle,
    [q("Ship now, or wait a week?"), opt("Ship now"), opt("Wait a month")],
    "asker", 2000,
  );

  // Host B: also still-un-ruled on B's own door (B has never seen A's edit), so the ruling is
  // legal too. Rules ordinal 1, quoting the text B actually saw at that ordinal.
  const hostB = new Client("ruler", BASE, seedFiles);
  const rulingFile = hostB.replyBlocks(
    threadHandle, [ruling("Wait a week", 1)], "ruler", 2000, turnHandle,
  );

  // Merge the SAME two-file set in both arrival orders, into fresh replays -- never one host
  // integrating into the other, so neither replay is privileged as "the real one".
  const order1 = [...seedFiles, editFile, rulingFile];
  const order2 = [...seedFiles, rulingFile, editFile];

  const doc1 = loadDoc(BASE, order1);
  const doc2 = loadDoc(BASE, order2);

  const turn1 = readThreads(doc1).find((t) => t.handle === threadHandle)!.replies
    .find((r) => r.handle === turnHandle)!;
  const turn2 = readThreads(doc2).find((t) => t.handle === threadHandle)!.replies
    .find((r) => r.handle === turnHandle)!;

  const card1 = questionCardOf(readThreads(doc1).find((t) => t.handle === threadHandle)!, turn1);
  const card2 = questionCardOf(readThreads(doc2).find((t) => t.handle === threadHandle)!, turn2);

  assert.notEqual(card1!.decided, null);
  assert.equal(card1!.decided!.quote, "Wait a week", "the ruling's own quoted text, never the edited slate");
  assert.equal(card1!.decided!.quoteMatchesSlate, false, "the slate at ordinal 1 has since changed");
  assert.equal(card1!.options[1]!.text, "Wait a month", "the slate itself really did change under the ordinal");

  assert.equal(
    JSON.stringify(card1), JSON.stringify(card2),
    "the fold's reading must not depend on arrival order",
  );

  assert.equal(serialize(doc1), serialize(doc2), "the underlying serialized docs must be byte-identical across orders");
});

test("the un-crossed case still matches: no concurrent edit, quote matches the slate", () => {
  const { seedFiles, threadHandle, turnHandle } = seedQuestionTurn();

  // Only host B acts: rules ordinal 1 over the untouched slate. No edit lands anywhere, so there
  // is nothing for the two arrival orders to disagree about -- this is the control.
  const hostB = new Client("ruler", BASE, seedFiles);
  const rulingFile = hostB.replyBlocks(
    threadHandle, [ruling("Wait a week", 1)], "ruler", 2000, turnHandle,
  );

  const order1 = [...seedFiles, rulingFile];
  const order2 = [...seedFiles, rulingFile]; // trivially one order, but replayed independently

  const doc1 = loadDoc(BASE, order1);
  const doc2 = loadDoc(BASE, order2);

  const turn1 = readThreads(doc1).find((t) => t.handle === threadHandle)!.replies
    .find((r) => r.handle === turnHandle)!;
  const card1 = questionCardOf(readThreads(doc1).find((t) => t.handle === threadHandle)!, turn1);

  assert.notEqual(card1!.decided, null);
  assert.equal(card1!.decided!.quote, "Wait a week");
  assert.equal(card1!.decided!.quoteMatchesSlate, true, "no edit landed -- the slate still matches the ruling's quote");
  assert.equal(card1!.options[1]!.text, "Wait a week");

  assert.equal(serialize(doc1), serialize(doc2));
});
