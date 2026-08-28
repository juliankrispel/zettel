import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, buildRetractReply, buildRetractThread } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";
import { materialize } from "@zettel/model";

registerCommentIsland();

// A tiny seeded doc + a comment with two replies, returning the client and the thread handle.
const seedWithReplies = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  // comment "Hello" (the seed's first run is the paragraph marker at position 0, so the
  // block's text starts at position 1 — take its first 5 characters, mirroring reactions.test.ts).
  const { handle } = c.comment(1, 6, "test", 1000);
  c.replyMarkdown(handle, "first reply", "test", 1001);
  c.replyMarkdown(handle, "second reply", "test", 1002);
  return { c, handle };
};

test("buildRetractReply tombstones a reply block; readThreads hides it by default", () => {
  const { c, handle } = seedWithReplies();
  const t0 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t0.replies.length, 2);
  const target = t0.replies[0]!.handle; // retract the first reply
  c.edit((doc, alloc) => buildRetractReply(doc, "julian", alloc, handle, target), "test", 1003);
  const t1 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t1.replies.length, 1);
  assert.equal(t1.replies[0]!.text, "second reply");
});

test("buildRetractThread tombstones the island + removes the anchor; default reading drops it", () => {
  const { c, handle } = seedWithReplies();
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), true);
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), "test", 1004);
  // default reading: the thread is gone
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);
});

// AMENDED BY TASK 9 (spec §5 / ADR 019 §5). It used to say "restores the reading exactly" and
// look the restored thread up BY ITS OLD HANDLE. That is the one thing undo of a retirement must
// never do: the retired set is grow-only, so an id, once retired, is retired forever. Undo
// RE-MINTS — a second life under a NEW handle carrying the same conversation, the same anchor
// span and the same resolved state — and the old handle stays out of the default reading. So the
// claim is now "restores the conversation exactly, modulo the handle".
test("retract thread → undo restores the conversation exactly, modulo the handle (a re-mint, not a resurrection)", () => {
  const { c, handle } = seedWithReplies();
  const readBefore = materialize(c.doc);
  const threadBefore = readThreads(c.doc).find((t) => t.handle === handle)!;
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), "test", 1004);
  const un = c.undo("test", 1005);
  assert.ok(un && "file" in un, "undo produced an inverse txn");
  assert.equal(materialize(c.doc), readBefore);                     // the READING round-trips exactly
  const rows = readThreads(c.doc);
  assert.equal(rows.length, 1, "exactly one thread in the reading — the re-mint, not two lives");
  const after = rows[0]!;
  assert.notEqual(after.handle, handle);                            // NEW handle: a second life
  assert.deepEqual(after.anchor, threadBefore.anchor);              // anchor re-added over the same span
  assert.equal(after.anchorText, threadBefore.anchorText);
  assert.equal(after.resolved, threadBefore.resolved);
  assert.deepEqual(after.replies.map((r) => r.text), threadBefore.replies.map((r) => r.text));
  // The old handle is gone from the default reading and stays retired.
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);
  assert.equal(readThreads(c.doc, { showDeleted: true }).some((t) => t.handle === handle), true);
});

test("showDeleted reveals a retracted thread with its deleter; default hides it", () => {
  const { c, handle } = seedWithReplies();
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), "test", 1004);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);                 // default: absent
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle);
  assert.ok(shown, "present under showDeleted");
  assert.equal(shown!.deleted, true);
  assert.equal(shown!.deletedBy, "julian");
});

test("showDeleted reveals a retracted reply with its deleter", () => {
  const { c, handle } = seedWithReplies();
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  c.edit((doc, alloc) => buildRetractReply(doc, "julian", alloc, handle, target), "test", 1003);
  const t = readThreads(c.doc, { showDeleted: true }).find((x) => x.handle === handle)!;
  const del = t.replies.find((r) => r.deleted);
  assert.ok(del, "deleted reply present under showDeleted");
  assert.equal(del!.deletedBy, "julian");
  assert.equal(t.replies.filter((r) => !r.deleted).length, 1); // the surviving reply
});

test("default readThreads is unchanged: no deleted field leakage breaks existing shape", () => {
  const { c, handle } = seedWithReplies();
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.deleted, false);
  assert.equal(t.replies.every((r) => r.deleted === false), true);
});

test("Client.retractThread / retractReply emit one new txn each (append-only) and hide by default", () => {
  const { c, handle } = seedWithReplies();
  const before = c.files().length;
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  const f1 = c.retractReply(handle, target, "test", 1003);
  const f2 = c.retractThread(handle, "test", 1004);
  assert.equal(c.files().length, before + 2);      // two NEW txn files, nothing rewritten
  assert.notEqual(f1.name, f2.name);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);
});

test("showDeleted CLI reading formats a retracted thread with its retractor", () => {
  const { c, handle } = seedWithReplies();
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), "test", 1004);
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
  // the CLI's commentsText(--show-deleted) must be able to render this: state + retractor available
  assert.equal(shown.deleted, true);
  assert.equal(shown.deletedBy, "julian");
});

// NOTE: replies live in the thread island's `body` SLOT sub-doc, which top-level `materialize()`
// does NOT recurse into — so the reply round-trip must be read via `readThreads` (the slot-aware
// reading), not materialize(). (materialize is the right primitive only for TOP-LEVEL text.)
test("gate: retract-reply → undo restores the reply reading exactly", () => {
  const { c, handle } = seedWithReplies();
  const repliesOf = () => readThreads(c.doc).find((t) => t.handle === handle)!.replies.map((r) => r.text);
  const before = repliesOf();
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  c.retractReply(handle, target, "test", 2001);
  assert.notDeepEqual(repliesOf(), before);        // the reply is gone from the default reading
  const un = c.undo("test", 2002);
  assert.ok(un && "file" in un);
  assert.deepEqual(repliesOf(), before);           // revive restores it. NOT serialize (livenessId lingers, ADR 016).
});

test("gate: record stays append-only — retract + undo only ADD txn files", () => {
  const { c, handle } = seedWithReplies();
  const n0 = c.files().length;
  c.retractThread(handle, "test", 3001);
  c.undo("test", 3002);
  assert.equal(c.files().length, n0 + 2);          // one retract file + one undo file, nothing rewritten
  // every file name is unique (append-only naming)
  const names = c.files().map((f) => f.name);
  assert.equal(new Set(names).size, names.length);
});

test("gate: deleted thread absent from default reading, present under showDeleted; three states distinct", () => {
  const { c, handle } = seedWithReplies();
  c.resolve(handle, "test", 4000);
  assert.equal(readThreads(c.doc).find((t) => t.handle === handle)!.resolved, true);   // resolved ≠ deleted
  c.retractThread(handle, "test", 4001);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);            // deleted: hidden default
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
  assert.equal(shown.deleted, true);
  assert.equal(shown.resolved, true);              // both flags coexist in the record; state = deleted wins for display
});
