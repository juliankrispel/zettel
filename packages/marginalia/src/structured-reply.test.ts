import { apply, arrayStore, createAllocator, marker, text, type Doc } from "@zettel/model";
import { buildComment, buildReplyRich, type InlinePara } from "./comments.js";
import { expect, test } from "vitest";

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

test("the canonical reply builder refuses the whole block set before minting any durable id", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const blocks = [
    { text: "valid first block", spans: [] },
    { text: "", spans: [], kind: "details" },
  ] as unknown as InlinePara[];

  expect(() => buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks))
    .toThrow(/block 2 has unsupported kind 'details'.*Nothing was written/);
  expect(alloc.alloc(1)[0]).toEqual({ agent: "writer", counter: 0 });
});

test("the canonical reply builder owns inline vocabulary validation too", () => {
  const seeded = seedThread();
  const alloc = createAllocator("writer");
  const blocks = [{
    text: "unsafe",
    spans: [{ type: "script", from: 0, to: 6 }],
  }];

  expect(() => buildReplyRich(seeded.doc, "writer", alloc, seeded.handle, blocks))
    .toThrow("reply: block 1 has unsupported mark 'script'. Nothing was written.");
  expect(alloc.alloc(1)[0], "validation must happen before the first durable mint")
    .toEqual({ agent: "writer", counter: 0 });
});
