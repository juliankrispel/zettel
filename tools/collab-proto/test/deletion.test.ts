import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, buildRetractReply } from "../src/comments.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

// A tiny seeded doc + a comment with two replies, returning the client and the thread handle.
const seedWithReplies = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  // comment "Hello" (the seed's first run is the paragraph marker at position 0, so the
  // block's text starts at position 1 — take its first 5 characters, mirroring reactions.test.ts).
  const { handle } = c.comment(1, 6, 1000);
  c.reply(handle, "first reply", 1001);
  c.reply(handle, "second reply", 1002);
  return { c, handle };
};

test("buildRetractReply tombstones a reply block; readThreads hides it by default", () => {
  const { c, handle } = seedWithReplies();
  const t0 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t0.replies.length, 2);
  const target = t0.replies[0]!.handle; // retract the first reply
  c.edit((doc, alloc) => buildRetractReply(doc, "julian", alloc, handle, target), 1003);
  const t1 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t1.replies.length, 1);
  assert.equal(t1.replies[0]!.text, "second reply");
});
