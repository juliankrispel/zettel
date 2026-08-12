import { test } from "node:test";
import assert from "node:assert/strict";
import { renderThread } from "../src/reading.ts";

test("a list reply prints its bullets, continuation lines indented under the reply", () => {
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
  // The bullet-presence assertions above pass even with NO indent at all (a flush-left "- two"
  // still matches /- two/). Anchor to the actual leading whitespace on the continuation line, so
  // deleting renderThread's `.split("\n").map(...)` indent step turns this assertion red.
  assert.match(out, /\n {4}- two/, "the second bullet must carry the reply's 4-space indent, not sit flush-left");
});

test("a paragraph-then-code reply indents every continuation line, including inside the fence", () => {
  // The CLI renderer's spelling (fence markers, blank-line paragraph separation) is Task 6's
  // contract, exercised by the exact expected string below. The other thing under test here is
  // the CLI reading layer's OWN behaviour:
  // every physical line renderThread emits after the reply's first must carry its indent, not
  // just list continuations -- a fenced code block is the other multi-line block kind a reply can
  // carry, and it must line up under the reply just as consistently.
  const thread = {
    handle: "t", resolved: false, deleted: false, anchor: null, anchorText: "x", reactions: [],
    replies: [{
      author: "julian", handle: "r", text: "intro\nline1\nline2", reactions: [], deleted: false,
      blocks: [
        { text: "intro", marks: [], kind: "paragraph" },
        { text: "line1\nline2", marks: [], kind: "code", lang: "js" },
      ],
    }],
  } as never;
  const out = renderThread(thread);
  assert.equal(
    out,
    "● “x”  thread=t\n" +
    "    julian: intro\n" +
    "    \n" +
    "    ```js\n" +
    "    line1\n" +
    "    line2\n" +
    "    ```   reply=r",
  );
});
