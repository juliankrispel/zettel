import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, mentionedSeats, seatsInDoc } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";
import { txnFromJson, txnOf } from "../src/txn-io.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, "test", 1000);
  return { c, handle };
};

const firstBlock = (c: Client, handle: string) =>
  readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
const markedText = (block: ReturnType<typeof firstBlock>, from: number, to: number): string => {
  const objects = block.objects ?? [];
  const plain = (offset: number) => offset - objects.filter((object) => object.offset < offset).length;
  return block.text.slice(plain(from), plain(to));
};

test("Client.replyMarkdown mints a mention when the seat is in the passed set", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "hey @sam take a look", "test", 1001, ["sam"]);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.text, "hey @sam take a look");
  assert.deepEqual(reply.blocks[0]!.objects, [{ offset: 4, seat: "sam" }]);
  assert.equal(reply.blocks[0]!.text, "hey  take a look");
});

test("without a seat set, an @token stays plain text (back-compatible call)", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "hey @sam", "test", 1001);
  assert.equal(firstBlock(c, handle).objects, undefined);
  assert.equal(firstBlock(c, handle).text, "hey @sam");
});

test("markdown and mentions compose: bold after a mention keeps its words", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "hey @sam **look** here", "test", 1001, ["sam"]);
  const block = firstBlock(c, handle);
  const bold = block.marks.find((m) => m.type === "bold")!;
  assert.equal(markedText(block, bold.from, bold.to), "look");
});

// The doorbell reads txn FILES, not in-memory transactions — but it parses them through txn-io
// FIRST, so what mentionedSeats receives is a reconstructed Transaction. This is the wire half of
// the contract whose in-memory half is pinned in packages/marginalia/src/mentions.test.ts
// ("finds a mention nested in an island slot's content"); read the two together before changing
// either, and do not rewrite the walker toward the on-disk JSON shape.
test("mentionedSeats survives serialize → parse of the txn file", () => {
  const { c, handle } = seed();
  const file = c.replyMarkdown(handle, "hey @sam", "test", 1001, ["sam"]);
  assert.deepEqual(mentionedSeats(txnOf(txnFromJson(file.json))), ["sam"]);
});

// A second seat replies over the same base, carrying the first client's txn files — the shape a
// real second session has. Its only mark on the record is inside a thread's body SLOT, which is
// exactly the case seatsInDoc has to recurse for.
test("seatsInDoc sees a seat that has only replied", () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const julian = new Client("julian", base, []);
  const { handle } = julian.comment(1, 6, "test", 1000);
  const sam = new Client("sam", base, julian.files());
  sam.replyMarkdown(handle, "sam only ever replied", "test", 1002);
  const seats = seatsInDoc(sam.doc);
  assert.ok(seats.includes("sam"), "a reply-only seat is mentionable");
  assert.ok(seats.includes("julian"));
});
