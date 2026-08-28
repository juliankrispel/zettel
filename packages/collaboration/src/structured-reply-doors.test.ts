import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { mentionedSeats, readThreads } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";
import { txnFromJson, txnOf } from "../src/txn-io.ts";

registerCommentIsland();

const seeded = (): { client: Client; handle: string } => {
  const client = new Client("writer", importMarkdown("Hello world.\n", "import/md"), []);
  const { handle } = client.comment(1, 6, "test", 1000);
  return { client, handle };
};

test("equivalent markdown and structured reply doors produce the same record transaction", () => {
  const markdown = seeded();
  const structured = seeded();

  const fromMarkdown = markdown.client.replyMarkdown(
    markdown.handle,
    "- **one @sam**\n- two",
    "test", 1001,
    ["sam"],
  );
  const fromBlocks = structured.client.replyBlocks(structured.handle, [
    {
      kind: "list-item",
      text: "one ",
      spans: [{ type: "bold", from: 0, to: 5 }],
      objects: [{ offset: 4, seat: "sam" }],
    },
    { kind: "list-item", text: "two", spans: [] },
  ], "test", 1001);

  assert.equal(fromBlocks.json, fromMarkdown.json);
});

test("the structured door carries mentions as objects without a sentinel character", () => {
  const { client, handle } = seeded();
  const file = client.replyBlocks(handle, [{
    text: "ask  now",
    spans: [],
    objects: [{ offset: 4, seat: "sam" }],
  }], "test", 1001);

  const reply = readThreads(client.doc).find((thread) => thread.handle === handle)!.replies[0]!;
  assert.equal(reply.text, "ask @sam now");
  assert.equal(reply.blocks[0]!.text, "ask  now");
  assert.deepEqual(reply.blocks[0]!.objects, [{ offset: 4, seat: "sam" }]);
  assert.deepEqual(mentionedSeats(txnOf(txnFromJson(file.json))), ["sam"]);
  assert.equal(file.json.includes("\ufffc"), false, "no placeholder character crossed the door");
});
