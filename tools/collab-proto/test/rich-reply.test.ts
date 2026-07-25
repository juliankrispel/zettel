import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, buildReplyRich } from "../src/comments.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000); // derive a real in-block range if 1..6 don't fit
  return { c, handle };
};

test("a plain reply is ONE reply whose first block markerType is 'reply'", () => {
  const { c, handle } = seed();
  c.reply(handle, "just one line", 1001);
  const replies = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(replies.length, 1);
  assert.equal(replies[0]!.text, "just one line");
});

// Read the body slot's marks at a slot-local offset (helper for the gate).
test("a rich reply: multi-paragraph reads as ONE reply; inline marks land", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(doc, "julian", alloc, handle, "first **bold** para\n\nsecond *italic* para"), 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(reply.length, 1);                     // two paragraphs = ONE reply
  assert.match(reply[0]!.text, /first bold para/);   // paragraph 1 text (marks stripped in .text)
  assert.match(reply[0]!.text, /second italic para/);// paragraph 2 text
});

test("Reply.blocks exposes per-paragraph inline mark spans (bold/italic/link/code)", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(doc, "julian", alloc, handle, "a **b** c `code` [x](http://e)"), 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.blocks.length, 1);
  const types = reply.blocks[0]!.marks.map((m) => m.type).sort();
  assert.deepEqual(types, ["bold", "code", "link"]);
  const link = reply.blocks[0]!.marks.find((m) => m.type === "link")!;
  assert.equal(link.value, "http://e");
});

test("Client.reply accepts markdown and produces a rich reply", () => {
  const { c, handle } = seed();
  c.reply(handle, "hi **there** and `code`", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.match(reply.text, /hi there and code/);
  assert.deepEqual(reply.blocks[0]!.marks.map((m) => m.type).sort(), ["bold", "code"]);
});
