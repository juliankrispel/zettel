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
// Row 120 now enforces the destination below: zero whole-record folds for typing and Backspace,
// and one bounded block walk, through the production SumTree and the replay Store. Conversation
// creation still has its own test because it really does change the record's thread membership.
import { createStore } from "../../../../../packages/editor-core/src/store.js";
import { expect, test } from "vitest";
import { apply, createAllocator, doc as makeDoc, marker, text, sumTree, type RunStore, readingOf, scopedFoldCounts, spliceAt, tx } from "@zettel/model";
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

test("a new conversation folds once, not once per asking module", () => {
  const alloc = createAllocator("new-comment");
  let doc = recordWith(12);
  paint(doc);
  const before = threadFoldCount();
  doc = apply(doc, buildComment(doc, alloc.agent, alloc, 1, 5).txn);
  paint(doc);
  expect(threadFoldCount() - before, "one new version, one fold").toBe(1);
});

// The real keystroke gate: the old test above creates a conversation, which legitimately
// changes the thread fold. Typing and Backspace change prose, including quoted anchor text.
test("forty conversations: typing and Backspace fold zero records and only the touched block", () => {
  const alloc = createAllocator("typing");
  let doc = recordWith(40);
  let wholeReads = 0, blockReads = 0;
  const counted = (store: RunStore): RunStore => ({ ...store,
    runs: () => { wholeReads++; return store.runs(); },
    runsFrom: id => { blockReads++; return store.runsFrom(id); },
    applySplice: (...args) => counted(store.applySplice(...args)),
    replaceRun: (...args) => counted(store.replaceRun(...args)),
  });
  doc = { ...doc, store: counted(sumTree([...doc.store.runs()])) };
  const store = createStore(doc, { agent: alloc.agent });
  let seq = 1;
  const markers = [...doc.store.runs()].filter(r => r.kind === "marker");
  const read = () => {
    paint(doc);
    const reading = readingOf(doc);
    for (const block of markers) reading.blockSpan(block.id);
  };
  read();
  const measured = [];
  for (const [offset, remove, insert] of [[2, 0, "x"], [2, 1, ""], [22, 0, "y"]] as const) {
    const before = scopedFoldCounts();
    const threadBefore = threadFoldCount();
    const txn = tx({ origin: "typing", agent: alloc.agent }, spliceAt(doc, offset, remove, insert ? [text(alloc.alloc(1)[0]!, insert)] : [], undefined, undefined, remove ? alloc.alloc(1)[0]! : undefined));
    store.applyExternal([{ txn, order: { seq: seq++, agent: alloc.agent, counter: seq }, consumed: seq }]);
    doc = store.getDoc();
    wholeReads = blockReads = 0;
    read();
    read();
    const after = scopedFoldCounts();
    const counts = { record: after.record - before.record, block: after.block - before.block, thread: after.thread - before.thread };
    expect(counts.record).toBe(0);
    expect(counts.block).toBeLessThanOrEqual(1);
    expect(counts.thread).toBe(0);
    expect(threadFoldCount() - threadBefore).toBe(0);
    expect(wholeReads).toBe(0);
    expect(blockReads).toBe(1);
    measured.push({ ...counts, wholeReads, blockReads });
  }
  console.log("scoped work, 40 conversations:", JSON.stringify(measured));
});
