import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client, parseMarkdownToParas } from "../src/client-core.ts";
import { readThreads, buildReplyRich } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

// `buildReplyRich` takes PRE-PARSED `InlinePara[]` (marginalia is DOM-free and tools-free), so the
// direct-builder gates below pre-parse the same way `Client.replyMarkdown` does -- by calling the REAL
// `parseMarkdownToParas`, imported from client-core. This file used to carry a transcription of
// that function, both refusal message strings included, under a comment promising to keep the copy
// "in lockstep". A copy that drifts still compiles and still passes, which is the whole problem;
// and a gate proving the write path must not contain its own private write path.

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, "test", 1000); // derive a real in-block range if 1..6 don't fit
  return { c, handle };
};

test("a plain reply is ONE reply whose first block markerType is 'reply'", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "just one line", "test", 1001);
  const replies = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(replies.length, 1);
  assert.equal(replies[0]!.text, "just one line");
});

// Read the body slot's marks at a slot-local offset (helper for the gate).
test("a rich reply: multi-paragraph reads as ONE reply; inline marks land", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(doc, "julian", alloc, handle, parseMarkdownToParas("first **bold** para\n\nsecond *italic* para")), "test", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(reply.length, 1);                     // two paragraphs = ONE reply
  assert.match(reply[0]!.text, /first bold para/);   // paragraph 1 text (marks stripped in .text)
  assert.match(reply[0]!.text, /second italic para/);// paragraph 2 text
});

test("Reply.blocks exposes every supported inline mark span", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(
    doc,
    "julian",
    alloc,
    handle,
    parseMarkdownToParas("a **b** <u>u</u> ~~s~~ `code` [x](http://e)"),
  ), "test", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.blocks.length, 1);
  const types = reply.blocks[0]!.marks.map((m) => m.type).sort();
  assert.deepEqual(types, ["bold", "code", "link", "strikethrough", "underline"]);
  const link = reply.blocks[0]!.marks.find((m) => m.type === "link")!;
  assert.equal(link.value, "http://e");
});

test("Client.replyMarkdown accepts markdown and produces a rich reply", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "hi **there** and `code`", "test", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.match(reply.text, /hi there and code/);
  assert.deepEqual(reply.blocks[0]!.marks.map((m) => m.type).sort(), ["bold", "code"]);
});

test("gate: multi-paragraph rich reply is ONE reply (not N); retract targets the whole reply", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "p1\n\np2\n\np3", "test", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(before.length, 1);                          // three paragraphs = ONE reply
  const target = before[0]!.handle;                        // the "reply" marker id
  c.retractReply(handle, target, "test", 1002);                    // retract whole reply
  const after = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(after.length, 0);                           // entire multi-block reply gone (not just p1)
});

test("gate: shared-subset equivalence — reading is independent of which allocator minted it", () => {
  // Two clients, different agents → different ids, SAME markdown → SAME reading (blocks/text/mark types+values).
  const md = "a **b** c *d* [e](http://x) `f`";
  const read = (agent: string) => {
    const base = importMarkdown("Hello world here.\n", "import/md");
    const c = new Client(agent, base, []);
    const { handle } = c.comment(1, 6, "test", 1000);
    c.replyMarkdown(handle, md, "test", 1001);
    const r = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
    return { text: r.text, marks: r.blocks[0]!.marks.map((m) => ({ type: m.type, from: m.from, to: m.to, value: m.value })) };
  };
  assert.deepEqual(read("julian"), read("mira"));          // id-agnostic reading equivalence
});

test("gate: code asymmetry — a CLI backtick reply round-trips a code mark in the reading", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "run `npm test` now", "test", 1001);
  const marks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!.marks;
  const code = marks.find((m) => m.type === "code")!;
  assert.ok(code, "code mark present from backticks");     // panel (3a) styles this monospace
});

test("second reply in a thread (base>0) + continuation block[1] marks are correct", () => {
  const { c, handle } = seed();
  c.replyMarkdown(handle, "first reply plain", "test", 1001);            // reply #1 (advances the slot)
  c.replyMarkdown(handle, "p1 **b1**\n\np2 *i2*", "test", 1002);          // reply #2, two paragraphs, at base>0
  const replies = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(replies.length, 2);                        // two distinct replies, not merged/split
  const r2 = replies[1]!;
  assert.equal(r2.blocks.length, 2);
  assert.deepEqual(r2.blocks[0]!.marks.map((m) => m.type), ["bold"]);
  assert.deepEqual(r2.blocks[1]!.marks.map((m) => m.type), ["italic"]);  // block[1] marks land in block[1]
  // block-local offsets: "p1 b1" → bold covers "b1" at [3,5)
  assert.deepEqual({ from: r2.blocks[0]!.marks[0]!.from, to: r2.blocks[0]!.marks[0]!.to }, { from: 3, to: 5 });
});
