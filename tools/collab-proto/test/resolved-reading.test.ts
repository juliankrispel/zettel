import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serialize, tx, parsePositionId } from "@zettel/model";
import { registerCommentIsland, setResolved } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { COMMENT_MARK } from "@zettel/marginalia";

registerCommentIsland();

const seed = () => serialize(doc(marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "Hello world")));

// The resolved-reading policy: a resolved thread leaves the reading (the paint pass skips it),
// but its comment mark op stays in the record forever; un-resolving brings it back. The paint
// filter is `!t.resolved`; the record is unchanged either way.
const visible = (c: Client) => c.threads().filter((t) => !t.resolved);
const commentMarkCount = (c: Client) => c.doc.markOps.filter((o) => o.type === COMMENT_MARK).length;

test("resolving a thread removes it from the reading but keeps the mark op in the record", () => {
  const julian = new Client("julian", seed());
  const { handle } = julian.comment(1, 6, "test");
  assert.equal(visible(julian).length, 1, "one visible thread before resolve");
  assert.equal(commentMarkCount(julian), 1, "one comment mark in the record");

  julian.resolve(handle, "test");
  assert.equal(visible(julian).length, 0, "the resolved thread leaves the reading");
  assert.equal(julian.threads().length, 1, "the thread is still in the record");
  assert.equal(commentMarkCount(julian), 1, "the comment mark op is STILL in the record");

  // un-resolve (setResolved false) brings the reading back
  julian.edit((d, a) => tx({ origin: "unresolve", agent: "julian" }, setResolved(parsePositionId(handle), a.alloc(1)[0]!, false)), "test");
  assert.equal(visible(julian).length, 1, "un-resolving brings the thread back into the reading");
  assert.equal(julian.threads()[0]!.resolved, false);
  assert.equal(commentMarkCount(julian), 1, "the mark never moved");
});

test("the join is by handle: each comment mark's value is its thread's handle", () => {
  const julian = new Client("julian", seed());
  const { handle } = julian.comment(1, 6, "test");
  const mark = julian.doc.markOps.find((o) => o.type === COMMENT_MARK)!;
  assert.equal(mark.value, handle, "the comment mark carries the thread handle as its value");
});
