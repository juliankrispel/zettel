import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, createAllocator, apply } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads, type InlinePara } from "./index.js";

beforeAll(() => registerCommentIsland());

const seedThread = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12);
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle };
};

test("a list-item reply block reaches the record as a list item", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const paras: InlinePara[] = [
    { text: "one", spans: [], kind: "list-item" },
    { text: "two", spans: [], kind: "list-item" },
  ];
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, paras));
  const reply = readThreads(after).find((t) => t.handle === handle)!.replies[0]!;
  expect(reply.blocks.map((b) => b.kind)).toEqual(["list-item", "list-item"]);
  expect(reply.blocks.map((b) => b.text)).toEqual(["one", "two"]);
});

test("an omitted kind reads back as paragraph", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, [{ text: "plain", spans: [] }]));
  const reply = readThreads(after).find((t) => t.handle === handle)!.replies[0]!;
  expect(reply.blocks[0]!.kind).toBe("paragraph");
});

test("G-2: two same-agent replies stay two, even when both are retyped", () => {
  const { doc: seeded, handle } = seedThread();

  const a = createAllocator("julian", 100);
  const afterFirst = apply(seeded, buildReplyRich(seeded, "julian", a, handle,
    [{ text: "first", spans: [], kind: "list-item" }]));

  const b = createAllocator("julian", 200);
  const afterSecond = apply(afterFirst, buildReplyRich(afterFirst, "julian", b, handle,
    [{ text: "second", spans: [], kind: "blockquote" }]));

  const replies = readThreads(afterSecond).find((t) => t.handle === handle)!.replies;
  // Same agent twice: opensNewReply's other two arms cannot rescue this. Only the untouched
  // markerType="reply" keeps them apart.
  expect(replies.length, "retyping must not merge two same-agent replies").toBe(2);
  expect(replies.map((r) => r.blocks[0]!.kind)).toEqual(["list-item", "blockquote"]);
});

test("a fenced block carries BOTH its kind and its lang", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle,
    [{ text: "x = 1", spans: [], kind: "code", lang: "python" }]));
  const block = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  expect(block.kind).toBe("code");
  expect(block.lang, "the second mark is the one that gets forgotten").toBe("python");
});

test("a task item carries BOTH its kind and its checked state", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, [
    { text: "done", spans: [], kind: "task-list-item", checked: true },
    { text: "todo", spans: [], kind: "task-list-item", checked: false },
  ]));
  const blocks = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.blocks;
  expect(blocks.map((b) => b.kind)).toEqual(["task-list-item", "task-list-item"]);
  expect(blocks.map((b) => b.checked)).toEqual([true, false]);
});
