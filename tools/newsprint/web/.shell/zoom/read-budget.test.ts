// @vitest-environment jsdom
//
// THE READING PAGE'S WHOLE-RECORD BUDGET. Every module that paints asks the record a question,
// and the expensive question is "what are all the conversations in this document?" -- a fold over
// the whole record. In 0.113.0 two new readers each asked it again per render; on the owner's
// `margin` record (464 transactions, 31 conversations) one fold costs 56ms, so typing crawled
// while every fixture in this repo (three conversations) stayed fast.
//
// So this counts FOLDS, not milliseconds: one per document version, however many modules ask and
// however many conversations the record holds. A fifth reader, or a reader that drops the cache,
// reds here on a small fixture instead of reaching the person with the longest record.
//
// ONE IS A RATCHET FLOOR, NOT THE DESTINATION (advisor/claude, 2026-09-11). A keystroke touches ONE
// BLOCK; nothing about the record's other history moved, so the by-design number of whole-record
// folds per keystroke is ZERO, and block-scoped work is at most the blocks touched. One fold per
// version still grows with history -- 56ms on `margin` today, worse on a record twice its size --
// so this file's `1` holds the line until scoped memoization lands (the row filed beside 106-110:
// derivations declare their scope, a transaction reports what it touched, and only memos whose
// scope moved recompute, guarded by equivalence against a fresh fold over a replayed real record).
// When that lands, the bar here becomes 0 per keystroke, with a record's FIRST paint the one
// legitimate fold.
import { expect, test } from "vitest";
import { apply, createAllocator, doc as makeDoc, marker, text } from "@zettel/model";
import { buildComment, threadFoldCount, type Thread } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { decorationsFor } from "../../threads.ts";
import { suggestionDecorations } from "./suggestion-marks.ts";
import { openConversationsOf } from "./marks.ts";

registerCommentIsland();

/** A record with `count` conversations, each anchored on its own sentence. */
const recordWith = (count: number) => {
  const alloc = createAllocator("julian");
  const sentence = (i: number) => `Sentence number ${String(i).padStart(2, "0")}.`;
  const stride = 1 + sentence(0).length;   // one block marker, then its characters
  const runs = [];
  for (let i = 0; i < count; i++) {
    runs.push(marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(sentence(i).length)[0]!, sentence(i)));
  }
  let doc = makeDoc(...runs);
  for (let i = 0; i < count; i++) {
    const at = 1 + i * stride;
    doc = apply(doc, buildComment(doc, "julian", alloc, at, at + 8).txn);
  }
  return doc;
};

/** What one paint of the reading page asks of one document version. */
const paint = (doc: Parameters<typeof decorationsFor>[0]): void => {
  decorationsFor(doc);
  suggestionDecorations(doc);
  openConversationsOf(doc);
};

test("one paint of a version folds the record once, whatever asks and however many conversations", () => {
  for (const conversations of [4, 40]) {
    const doc = recordWith(conversations);
    paint(doc); // the version's first paint pays for the fold
    const before = threadFoldCount();
    paint(doc);
    paint(doc);
    expect(threadFoldCount() - before,
      `${conversations} conversations: two more paints of the SAME version must fold nothing`).toBe(0);
  }
});

test("a new version folds once, not once per asking module", () => {
  const alloc = createAllocator("julian");
  let doc = recordWith(12);
  paint(doc);
  const before = threadFoldCount();
  doc = apply(doc, buildComment(doc, "julian", alloc, 1, 5).txn);  // a keystroke's worth of change
  paint(doc);
  expect(threadFoldCount() - before, "one new version, one fold").toBe(1);
});
