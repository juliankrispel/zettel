import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, createAllocator, apply } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment,
  buildReplyRich,
  buildResolve,
  buildReopen,
  readThreads,
  blockToHtml,
  buildRetractThread,
  type InlinePara,
  type ReplyBlock,
} from "./index.js";

// Doc-level unit tests for the moved comment mechanics (comments.ts + reply-render.ts).
// No Client, no importMarkdown (those are tools concerns) — a hand-built Doc + a bare
// createAllocator exercises the same public surface the @zettel/collaboration tests drove
// through Client, proving the package works standalone.

beforeAll(() => registerCommentIsland());

// A tiny seeded doc: one paragraph block "hello world" (marker at position 0, text at
// positions 1..11), plus a comment filed over "hello" (positions 1..6).
const seed = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), alloc, handle };
};

test("buildComment -> readThreads sees one open (unresolved, reply-less) thread", () => {
  const { doc: d, handle } = seed();
  const threads = readThreads(d);
  expect(threads.length).toBe(1);
  expect(threads[0]!.handle).toBe(handle);
  expect(threads[0]!.resolved).toBe(false);
  expect(threads[0]!.deleted).toBe(false);
  expect(threads[0]!.replies).toEqual([]);
  expect(threads[0]!.anchorText).toBe("hello");
});

test("buildReplyRich with two pre-parsed InlinePara -> ONE reply, two blocks, right mark spans", () => {
  const { doc: d, alloc, handle } = seed();
  const paras: InlinePara[] = [
    { text: "a b", spans: [{ type: "bold", from: 2, to: 3 }] },
    { text: "c d", spans: [{ type: "italic", from: 0, to: 1 }] },
  ];
  const txn = buildReplyRich(d, "julian", alloc, handle, paras);
  const after = apply(d, txn);
  const replies = readThreads(after).find((t) => t.handle === handle)!.replies;
  expect(replies.length).toBe(1);              // two paragraphs = ONE reply
  expect(replies[0]!.blocks.length).toBe(2);
  expect(replies[0]!.blocks[0]!.text).toBe("a b");
  expect(replies[0]!.blocks[0]!.marks.map((m) => m.type)).toEqual(["bold"]);
  expect(replies[0]!.blocks[1]!.text).toBe("c d");
  expect(replies[0]!.blocks[1]!.marks.map((m) => m.type)).toEqual(["italic"]);
});

test("blockToHtml wraps a bold span in <strong>", () => {
  const block: ReplyBlock = { text: "a b", marks: [{ type: "bold", from: 2, to: 3 }], kind: "paragraph" };
  expect(blockToHtml(block)).toBe("a <strong>b</strong>");
});

test("blockToHtml renders underline and strikethrough as <u>/<s>", () => {
  const block: ReplyBlock = {
    text: "under gone",
    marks: [
      { type: "underline", from: 0, to: 5 },
      { type: "strikethrough", from: 6, to: 10 },
    ],
    kind: "paragraph",
  };
  expect(blockToHtml(block)).toBe("<u>under</u> <s>gone</s>");
});

// Task 8's D2 ruling: reopen is a sibling of resolve -- the same setResolved island op with
// false in place of true, so a resolve -> reopen round trip must leave the thread exactly as
// buildComment left it: unresolved, open for the rail/pane classify() logic to pick up again.
test("buildResolve -> buildReopen round-trips a thread back to unresolved", () => {
  const { doc: d, alloc, handle } = seed();
  const resolved = apply(d, buildResolve(d, "julian", alloc, handle));
  expect(readThreads(resolved).find((t) => t.handle === handle)!.resolved).toBe(true);
  const reopened = apply(resolved, buildReopen(resolved, "julian", alloc, handle));
  expect(readThreads(reopened).find((t) => t.handle === handle)!.resolved).toBe(false);
});

test("buildRetractThread: absent from default reading, present + attributed under showDeleted", () => {
  const { doc: d, alloc, handle } = seed();
  const after = apply(d, buildRetractThread(d, "julian", alloc, handle));
  expect(readThreads(after).some((t) => t.handle === handle)).toBe(false); // hidden by default
  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === handle);
  expect(shown).toBeTruthy();
  expect(shown!.deleted).toBe(true);
  expect(shown!.deletedBy).toBe("julian");
});
