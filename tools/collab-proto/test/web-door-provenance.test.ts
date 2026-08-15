import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { txnFromJson } from "../src/txn-io.ts";
import {
  replyWithDoor, resolveWithDoor, insertTextWithDoor, deleteRangeWithDoor, commentWithDoor,
} from "../web/doors.ts";

// Task 6, fix round 1: `tools/collab-proto/web/main.ts` is a second live browser surface (the
// one Julian edits the homepage record through, per CLAUDE.md) that the original Task 6 sweep
// missed -- it posted five kinds of transaction (reply, resolve, insert, delete, comment) with
// no `meta.door` at all. These gates drive the extracted `web/doors.ts` helpers directly, the
// same way this package's other tests drive `Client` directly rather than importing main.ts
// (main.ts touches `document`/`location`/`fetch` at module top level -- see
// sibling-order-live.test.ts's header comment for why nothing there is importable from a plain
// node:test file). `doors.ts` has no DOM dependency, and main.ts's five call sites now call
// exactly these five functions -- proving these functions stamp correctly proves main.ts does.

registerCommentIsland();

const doorOf = (file: { readonly json: string }): unknown =>
  (txnFromJson(file.json).meta as { door?: unknown }).door;

const seedClient = (): Client => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, "Zettel is different.", 1_785_000_000_000);
  return client;
};

test("collab-proto/web's five write paths each stamp editor/collab-proto/<verb>", () => {
  const client = seedClient();

  const { file: commentFile, handle } = commentWithDoor(client, 1, 7, 1000);
  assert.equal(doorOf(commentFile), "editor/collab-proto/comment");
  assert.ok(handle, "commentWithDoor still returns a real thread handle");

  const replyFile = replyWithDoor(client, handle, "a reply", 1001);
  assert.equal(doorOf(replyFile), "editor/collab-proto/reply");

  const resolveFile = resolveWithDoor(client, handle, 1002);
  assert.equal(doorOf(resolveFile), "editor/collab-proto/resolve");

  const insertFile = insertTextWithDoor(client, 1, "X", 1003);
  assert.equal(doorOf(insertFile), "editor/collab-proto/insert");
  assert.ok(client.textContent().includes("X"), "insertTextWithDoor still mints a real edit, not just a label");

  const deleteFile = deleteRangeWithDoor(client, 1, 1, 1004);
  assert.equal(doorOf(deleteFile), "editor/collab-proto/delete");
  assert.ok(!client.textContent().includes("X"), "deleteRangeWithDoor still mints a real edit, not just a label");
});

test("each door is genuinely distinct -- no two verbs collapse onto the same string", () => {
  const client = seedClient();
  const { file: commentFile, handle } = commentWithDoor(client, 1, 7, 2000);
  const doors = [
    doorOf(commentFile),
    doorOf(replyWithDoor(client, handle, "a reply", 2001)),
    doorOf(resolveWithDoor(client, handle, 2002)),
    doorOf(insertTextWithDoor(client, 1, "X", 2003)),
    doorOf(deleteRangeWithDoor(client, 1, 1, 2004)),
  ];
  assert.equal(new Set(doors).size, 5, `expected 5 distinct doors, got ${JSON.stringify(doors)}`);
});
