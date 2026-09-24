import { expect, test } from "vitest";
import { Client } from "@zettel/collaboration";
import { readThreads, type Thread } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { conversationTree, replyCountLabel, DEEP_THREADS } from "./branch.ts";

// WITHOUT THIS EVERY ASSERTION BELOW PASSES WHILE MEASURING NOTHING. `readThreads` decodes
// comment-thread islands through a registry that is empty until this runs, and an unregistered
// read does not throw -- every thread comes back with `replies: []`, so every tree here would be
// empty and every count zero.
registerCommentIsland();

const PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";
const T0 = 1_785_000_000_000;

const opened = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const thread = client.comment(1, 8, "julian", T0).handle;
  return { client, thread };
};

const threadOf = (client: Client, handle: string): Thread => {
  const found = readThreads(client.doc).find((t) => t.handle === handle);
  expect(found, "the fixture's own thread must be readable").toBeDefined();
  return found!;
};

/** The reply whose text is `text`, so a fixture never depends on reply ORDER to name a handle. */
const handleOf = (thread: Thread, body: string): string => {
  const found = thread.replies.find((r) => r.text.includes(body));
  expect(found, `no reply reading ${JSON.stringify(body)}`).toBeDefined();
  return found!.handle;
};

test("replyCountLabel counts, pluralises, and says nothing at zero", () => {
  expect(replyCountLabel(0)).toBe("");
  expect(replyCountLabel(1)).toBe("1 reply");
  expect(replyCountLabel(3)).toBe("3 replies");
});

// THE FIXTURE IS ASSERTED BEFORE ANYTHING IS ASSERTED ABOUT IT. A thread whose replies are all
// top-level makes every branch assertion below vacuously true -- `heads` would be everything,
// every count zero, and a tree that did nothing at all would pass. So the first thing this checks
// is that the record really carries a reply answering a NAMED turn.
const branched = () => {
  const { client, thread } = opened();
  client.replyMarkdown(thread, "the opening question", "test", T0 + 1);
  const root = handleOf(threadOf(client, thread), "the opening question");
  client.replyMarkdown(thread, "an answer to that", "test", T0 + 2, [], root);
  client.replyMarkdown(thread, "a second answer", "test", T0 + 3, [], root);
  client.replyMarkdown(thread, "a separate top-level point", "test", T0 + 4);
  const read = threadOf(client, thread);
  expect(read.replies).toHaveLength(4);
  expect(
    read.replies.filter((r) => r.inReplyTo !== undefined),
    "the fixture must really carry replies answering a named turn",
  ).toHaveLength(2);
  return { client, thread, read, root };
};

// FLAT (2026-09-24, owner's call: "disable deep threads for now, regular threads will do").
// A branch used to be a separate PAGE reached through a reply-count door. The marks that made one
// are untouched in the record -- only the FOLD changed -- so `referenceOf` still says which message
// a turn answers and `rootOf` still resolves an old deep link. What is gone is the second level.
test("every turn sits on the one list, in the order it was written", () => {
  const { read, root } = branched();
  const tree = conversationTree(read);

  expect(tree.heads.map((r) => r.text)).toEqual([
    "the opening question",
    "an answer to that",
    "a second answer",
    "a separate top-level point",
  ]);
  // No door anywhere: nothing is one level down any more, so nothing has a count.
  for (const reply of read.replies) {
    expect(tree.countOf(reply.handle), `${reply.text} must open onto nothing`).toBe(0);
    expect(tree.childrenOf(reply.handle)).toEqual([]);
  }
  // THE REFERENCE SURVIVES THE FLATTENING -- it is now the only carrier of "this answers that",
  // which the branch shape used to say positionally.
  const answer = handleOf(read, "an answer to that");
  expect(tree.referenceOf(answer)?.handle).toBe(root);
});

// CARDINALITY IS THE GATE. Every reply must land in exactly one bucket -- a reply that appears both
// at the thread node and under a turn renders twice, and one that appears in neither is simply
// unreachable, which is the failure a reader cannot see and a screenshot cannot show.
const everyReplyOnce = (thread: Thread): void => {
  const tree = conversationTree(thread);
  const seen = [
    ...tree.heads.map((r) => r.handle),
    ...thread.replies.flatMap((r) => tree.childrenOf(r.handle).map((c) => c.handle)),
  ];
  expect(new Set(seen).size, "no reply may appear twice").toBe(seen.length);
  expect([...seen].sort()).toEqual([...thread.replies.map((r) => r.handle)].sort());
};

test("every reply appears exactly once across the tree", () => {
  everyReplyOnce(branched().read);
});

test("a reply to a reply joins the one list and keeps naming what it answered", () => {
  const { client, thread } = opened();
  client.replyMarkdown(thread, "the opening question", "test", T0 + 1);
  const root = handleOf(threadOf(client, thread), "the opening question");
  client.replyMarkdown(thread, "a first answer", "test", T0 + 2, [], root);
  const middle = handleOf(threadOf(client, thread), "a first answer");
  client.replyMarkdown(thread, "answering the answer", "test", T0 + 3, [], middle);
  const read = threadOf(client, thread);
  expect(read.replies).toHaveLength(3);

  const tree = conversationTree(read);
  expect(tree.heads.map((r) => r.text)).toEqual([
    "the opening question",
    "a first answer",
    "answering the answer",
  ]);
  expect(tree.countOf(root)).toBe(0);
  expect(tree.childrenOf(root)).toEqual([]);
  const last = handleOf(read, "answering the answer");
  // AN OLD DEEP LINK STILL LANDS. `rootOf` is what turns a link to a nested turn into its thread,
  // and it must keep working or every link written while branches existed breaks.
  expect(tree.rootOf(last)?.handle).toBe(root);
  // Answering an answer named the MIDDLE turn, and still does -- the depth is gone, not the fact.
  expect(tree.referenceOf(last)?.handle).toBe(middle);
  everyReplyOnce(read);
});

// A BRANCH WHOSE HEAD IS GONE. `foldBranches` roots such a branch at the retracted handle and
// hands back `root: null` -- there is no turn to draw, so there is no door to draw either. Its
// members surface at the thread node, where they were before, rather than sitting behind a door
// that cannot exist. Nothing is lost; that is what the cardinality check re-run here proves.
test("replies to a retracted turn surface at the thread node rather than vanishing", () => {
  const { client, thread } = opened();
  client.replyMarkdown(thread, "the opening question", "test", T0 + 1);
  const root = handleOf(threadOf(client, thread), "the opening question");
  client.replyMarkdown(thread, "an answer to that", "test", T0 + 2, [], root);
  client.retractReply(thread, root, "test", T0 + 3);

  const read = threadOf(client, thread);
  expect(read.replies.map((r) => r.text), "the retracted turn is off the default view")
    .toEqual(["an answer to that"]);
  const tree = conversationTree(read);
  expect(tree.heads.map((r) => r.text)).toEqual(["an answer to that"]);
  everyReplyOnce(read);
});

test("a thread with no replies has an empty tree, and every lookup answers rather than throwing", () => {
  const { client, thread } = opened();
  const tree = conversationTree(threadOf(client, thread));
  expect(tree.heads).toEqual([]);
  expect(tree.countOf("9.bm9ib2R5")).toBe(0);
  expect(tree.childrenOf("9.bm9ib2R5")).toEqual([]);
  expect(tree.turnOf("9.bm9ib2R5")).toBeNull();
});

test("turnOf finds a live turn by handle and nothing else", () => {
  const { read, root } = branched();
  const tree = conversationTree(read);
  expect(tree.turnOf(root)!.text).toContain("the opening question");
  expect(tree.turnOf("9.bm9ib2R5")).toBeNull();
});

// THE SECOND LEVEL IS OFF, NOT GONE (2026-09-24). `conversationTree(thread, true)` is the fold
// Level 3 was built on, kept exercised so turning DEEP_THREADS back on restores a specified
// feature rather than a remembered one. These are the assertions the flat tests above replaced.
test("DEEP_THREADS is off, so the default fold is the flat one", () => {
  expect(DEEP_THREADS).toBe(false);
  const { read } = branched();
  expect(conversationTree(read).heads).toHaveLength(4);
});

test("deep fold: a thread node shows the turns nobody is answering; members move one level down", () => {
  const { read, root } = branched();
  const tree = conversationTree(read, true);

  expect(tree.heads.map((r) => r.text)).toEqual([
    "the opening question",
    "a separate top-level point",
  ]);
  expect(tree.countOf(root)).toBe(2);
  expect(tree.childrenOf(root).map((r) => r.text)).toEqual(["an answer to that", "a second answer"]);
  // A top-level turn nobody answered opens onto nothing, so it gets no door.
  expect(tree.countOf(tree.heads[1]!.handle)).toBe(0);
  // Deep, a direct answer needs no label: the head above it already says what it answers.
  expect(tree.referenceOf(handleOf(read, "an answer to that"))).toBeNull();
});

test("deep fold: every reply still appears exactly once across the tree", () => {
  const read = branched().read;
  const tree = conversationTree(read, true);
  const seen = [
    ...tree.heads.map((r) => r.handle),
    ...read.replies.flatMap((r) => tree.childrenOf(r.handle).map((c) => c.handle)),
  ];
  expect(new Set(seen).size, "no reply may appear twice").toBe(seen.length);
  expect([...seen].sort()).toEqual([...read.replies.map((r) => r.handle)].sort());
});
