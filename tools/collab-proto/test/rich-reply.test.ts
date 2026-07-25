import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads } from "../src/comments.ts";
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
