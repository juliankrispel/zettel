import { test } from "node:test";
import assert from "node:assert/strict";
import { renderThread } from "../src/reading.ts";

test("a list reply prints its bullets", () => {
  const thread = {
    handle: "t", resolved: false, deleted: false, anchor: null, anchorText: "x", reactions: [],
    replies: [{
      author: "julian", handle: "r", text: "one\ntwo", reactions: [], deleted: false,
      blocks: [
        { text: "one", marks: [], kind: "list-item" },
        { text: "two", marks: [], kind: "list-item" },
      ],
    }],
  } as never;
  const out = renderThread(thread);
  assert.match(out, /- one/);
  assert.match(out, /- two/);
  assert.doesNotMatch(out, /- one - two/, "the flattened join-with-space defect the write path already fixed");
});
