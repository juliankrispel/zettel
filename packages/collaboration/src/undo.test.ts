import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serialize, materialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";

registerCommentIsland();
const seed = () => serialize(doc(marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "Hello world")));
const readText = (c: Client) => materialize(c.doc);

test("edit -> undo reverts the reading and broadcasts the inverse as a new txn", () => {
  const c = new Client("julian", seed());
  const before = readText(c);
  c.insertText(11, "!", "test"); // "Hello world!"
  assert.ok(readText(c).includes("!"));
  const res = c.undo("test");
  assert.ok(res && "file" in res, "undo produced an inverse txn to post");
  assert.equal(readText(c), before, "the reading is reverted");
  assert.equal(c.files().length, 2, "edit + inverse are BOTH on the wire (undo is a broadcast, not a rewind)");
});

test("undo -> redo -> undo exactness", () => {
  const c = new Client("julian", seed());
  c.insertText(11, "!", "test");
  const edited = readText(c);
  c.undo("test");
  const undone = readText(c);
  assert.notEqual(edited, undone);
  c.redo("test");
  assert.equal(readText(c), edited, "redo restores the edit exactly");
  c.undo("test");
  assert.equal(readText(c), undone, "a second undo reverts it again exactly");
});

test("nothing to undo returns null, never throws", () => {
  const c = new Client("julian", seed());
  assert.equal(c.undo("test"), null);
  assert.equal(c.redo("test"), null);
});

test("a remote txn arriving between edit and undo corrupts neither replica", () => {
  const julian = new Client("julian", seed());
  const advisor = new Client("advisor/cli", seed());

  const edit = julian.insertText(11, "!", "test"); // julian: "Hello world!"
  const remote = advisor.insertText(0, "X", "test"); // advisor concurrently: "XHello world"
  julian.integrate([remote]); // the remote lands BETWEEN julian's edit and his undo

  const u = julian.undo("test"); // julian undoes his "!"
  assert.ok(u && "file" in u);

  advisor.integrate([edit, u.file]); // advisor receives julian's edit + its undo
  julian.integrate([]); // julian already has everything

  assert.equal(julian.digest(), advisor.digest(), "both replicas converge");
  assert.ok(!readText(julian).includes("!"), "julian's edit is undone");
  assert.ok(readText(julian).includes("X"), "the remote edit survives on both");
});
