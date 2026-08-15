import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { txnFromJson } from "../src/txn-io.ts";

// Task 6, fix round 1: `tools/collab-proto/web/main.ts` is a second live browser surface (the
// one Julian edits the homepage record through, per CLAUDE.md) that the original Task 6 sweep
// missed -- it posted five kinds of transaction (reply, resolve, insert, delete, comment) with
// no `meta.door` at all. Task 6b (structured-writes-v2) retired the `web/doors.ts` decode-patch-
// reencode helpers this file used to drive: `envelopeOf` now takes a required `door`, so
// `Client`'s own verbs (replyMarkdown, resolve, insertText, deleteRange, comment) take the door
// as a real parameter and stamp it at birth -- there is no longer a post-hoc file to patch. These
// gates drive `Client` directly with the SAME door literals main.ts's five call sites pass,
// proving the stamps main.ts produces are correct without needing to import main.ts itself
// (main.ts touches `document`/`location`/`fetch` at module top level -- see
// sibling-order-live.test.ts's header comment for why nothing there is importable from a plain
// node:test file).

registerCommentIsland();

const doorOf = (file: { readonly json: string }): unknown =>
  (txnFromJson(file.json).meta as { door?: unknown }).door;

const seedClient = (): Client => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, "Zettel is different.", "editor/collab-proto/insert", 1_785_000_000_000);
  return client;
};

test("collab-proto/web's five write paths each stamp editor/collab-proto/<verb>", () => {
  const client = seedClient();

  const { file: commentFile, handle } = client.comment(1, 7, "editor/collab-proto/comment", 1000);
  assert.equal(doorOf(commentFile), "editor/collab-proto/comment");
  assert.ok(handle, "comment still returns a real thread handle");

  const replyFile = client.replyMarkdown(handle, "a reply", "editor/collab-proto/reply", 1001);
  assert.equal(doorOf(replyFile), "editor/collab-proto/reply");

  const resolveFile = client.resolve(handle, "editor/collab-proto/resolve", 1002);
  assert.equal(doorOf(resolveFile), "editor/collab-proto/resolve");

  const insertFile = client.insertText(1, "X", "editor/collab-proto/insert", 1003);
  assert.equal(doorOf(insertFile), "editor/collab-proto/insert");
  assert.ok(client.textContent().includes("X"), "insertText still mints a real edit, not just a label");

  const deleteFile = client.deleteRange(1, 1, "editor/collab-proto/delete", 1004);
  assert.equal(doorOf(deleteFile), "editor/collab-proto/delete");
  assert.ok(!client.textContent().includes("X"), "deleteRange still mints a real edit, not just a label");
});

test("each door is genuinely distinct -- no two verbs collapse onto the same string", () => {
  const client = seedClient();
  const { file: commentFile, handle } = client.comment(1, 7, "editor/collab-proto/comment", 2000);
  const doors = [
    doorOf(commentFile),
    doorOf(client.replyMarkdown(handle, "a reply", "editor/collab-proto/reply", 2001)),
    doorOf(client.resolve(handle, "editor/collab-proto/resolve", 2002)),
    doorOf(client.insertText(1, "X", "editor/collab-proto/insert", 2003)),
    doorOf(client.deleteRange(1, 1, "editor/collab-proto/delete", 2004)),
  ];
  assert.equal(new Set(doors).size, 5, `expected 5 distinct doors, got ${JSON.stringify(doors)}`);
});
