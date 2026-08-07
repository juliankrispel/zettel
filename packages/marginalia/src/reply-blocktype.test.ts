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
