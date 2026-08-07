import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, createAllocator, apply, type Allocator, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildEditReply, buildReply, buildReplyRich, buildReact, readThreads, type InlinePara } from "./index.js";

// `react` and the reply-slot ops are island changes dispatched through the global island
// registry; unregistered, `apply` silently no-ops them (ops.ts's `if (!facet) return doc;`) and
// every assertion below would read as though the write never happened.
beforeAll(() => { registerCommentIsland(); });

const AUTHOR = "julian";
// Sorts BELOW the author under pidCompare (agent name first) — see the two rank tests below.
const EDITOR = "cc/peer";

// One thread over "hello", with `bodies` replies filed by `author`. In-memory only -- nothing
// in this file creates, reads or writes a record directory.
const seed = (bodies: readonly string[], author: string = AUTHOR) => {
  const alloc = createAllocator(AUTHOR, 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  let d: Doc = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(d, AUTHOR, alloc, 1, 6);
  d = apply(d, txn);
  const replyAlloc = createAllocator(author, 500);
  for (const body of bodies) d = apply(d, buildReply(d, author, replyAlloc, handle, body));
  return { doc: d, handle, alloc, replyAlloc };
};

const thread = (d: Doc, handle: string) => readThreads(d).find((t) => t.handle === handle)!;
const para = (text: string) => [{ text, spans: [] }];

test("an edit replaces the reply's text and keeps its handle", () => {
  const s = seed(["lets do it"]);
  const before = thread(s.doc, s.handle).replies[0]!;
  expect(before.blocks.map((b) => b.text)).toEqual(["lets do it"]);

  const d = apply(s.doc, buildEditReply(s.doc, AUTHOR, s.replyAlloc, s.handle, before.handle, para("let's do it")));

  const after = thread(d, s.handle);
  expect(after.replies, "an edit must not add a reply").toHaveLength(1);
  expect(after.replies[0]!.handle, "the reply must keep its identity").toBe(before.handle);
  expect(after.replies[0]!.blocks.map((b) => b.text)).toEqual(["let's do it"]);
});

// The whole point of "in place": a reply that is deleted and re-added is a DIFFERENT reply,
// and its reactions are orphaned. Preserving the first-block marker is what keeps them.
test("an edit preserves the reply's reactions", () => {
  const s = seed(["lets do it"]);
  const replyHandle = thread(s.doc, s.handle).replies[0]!.handle;
  const reactor: Allocator = createAllocator("cc/peer", 900);
  let d = apply(s.doc, buildReact(s.doc, "cc/peer", reactor, s.handle, replyHandle, "👍", true));
  expect(thread(d, s.handle).replies[0]!.reactions, "fixture: the reaction landed").toHaveLength(1);

  d = apply(d, buildEditReply(d, AUTHOR, s.replyAlloc, s.handle, replyHandle, para("let's do it")));

  const after = thread(d, s.handle).replies[0]!;
  expect(after.blocks.map((b) => b.text)).toEqual(["let's do it"]);
  expect(after.reactions.map((r) => ({ emoji: r.emoji, count: r.count })))
    .toEqual([{ emoji: "👍", count: 1 }]);
});

test("an edit keeps the reply's position among its siblings", () => {
  const s = seed(["first", "second", "third"]);
  const middle = thread(s.doc, s.handle).replies[1]!.handle;

  const d = apply(s.doc, buildEditReply(s.doc, AUTHOR, s.replyAlloc, s.handle, middle, para("SECOND")));

  expect(thread(d, s.handle).replies.map((r) => r.blocks.map((b) => b.text).join("")))
    .toEqual(["first", "SECOND", "third"]);
});

test("an edit can grow a reply into several paragraphs", () => {
  const s = seed(["one line"]);
  const replyHandle = thread(s.doc, s.handle).replies[0]!.handle;

  const d = apply(s.doc, buildEditReply(s.doc, AUTHOR, s.replyAlloc, s.handle, replyHandle,
    [{ text: "first para", spans: [] }, { text: "second para", spans: [] }]));

  const after = thread(d, s.handle);
  expect(after.replies, "still ONE reply, with two blocks").toHaveLength(1);
  expect(after.replies[0]!.blocks.map((b) => b.text)).toEqual(["first para", "second para"]);
  expect(after.replies[0]!.handle).toBe(replyHandle);
});

test("an edit can shrink a multi-paragraph reply back to one", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = s.doc;
  d = apply(d, buildReplyRich(d, AUTHOR, alloc, s.handle,
    [{ text: "para one", spans: [] }, { text: "para two", spans: [] }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  expect(thread(d, s.handle).replies[0]!.blocks, "fixture: two blocks").toHaveLength(2);

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, para("just one now")));

  expect(thread(d, s.handle).replies).toHaveLength(1);
  expect(thread(d, s.handle).replies[0]!.blocks.map((b) => b.text)).toEqual(["just one now"]);
});

// PIN 4. A peer's transaction lands INSIDE the edited reply's range between the moment the edit
// opened on screen and the moment it saves.
//
// The policy is LAST-WRITER-WINS over the range, and the mechanism that makes it safe is that
// the splice is built from a range looked up at SAVE time, from the reply's handle. ADR 024: a
// reference crossing a boundary is a name, never an offset -- and the boundary this one crosses
// is TIME. `buildEditReply` takes no range parameter, so the early-capture version is not
// expressible at a call site; the red-first check for this test is to hoist the lookup into a
// parameter and watch it fail.
test("a peer edit landing inside the range mid-edit yields a well-formed, last-writer-wins record", () => {
  const s = seed(["original text"]);
  const replyHandle = thread(s.doc, s.handle).replies[0]!.handle;

  // The peer gets there first, rewriting the very range our save is about to target.
  const peerAlloc = createAllocator("cc/peer", 900);
  let d = apply(s.doc, buildEditReply(s.doc, "cc/peer", peerAlloc, s.handle, replyHandle, para("peer's version")));
  expect(thread(d, s.handle).replies[0]!.blocks.map((b) => b.text), "fixture: the peer landed first")
    .toEqual(["peer's version"]);

  // Our save builds its splice NOW, against the doc as it actually is.
  d = apply(d, buildEditReply(d, AUTHOR, s.replyAlloc, s.handle, replyHandle, para("my version")));

  const after = thread(d, s.handle);
  expect(after.replies, "the thread must not have grown a phantom reply").toHaveLength(1);
  expect(after.replies[0]!.handle, "and it is still the same reply").toBe(replyHandle);
  expect(after.replies[0]!.blocks.map((b) => b.text), "last writer wins over the range")
    .toEqual(["my version"]);
  expect(after.replies[0]!.deleted, "and it is not a tombstone").toBe(false);
});

// The neighbours must be untouched by a concurrent edit in the middle -- a splice that ran at a
// stale offset would eat into whichever reply now occupies it.
test("a concurrent edit does not disturb the replies around it", () => {
  const s = seed(["before", "target", "after"]);
  const target = thread(s.doc, s.handle).replies[1]!.handle;
  const peerAlloc = createAllocator("cc/peer", 900);

  let d = apply(s.doc, buildEditReply(s.doc, "cc/peer", peerAlloc, s.handle, target, para("peer rewrote the middle")));
  d = apply(d, buildEditReply(d, AUTHOR, s.replyAlloc, s.handle, target, para("and then I did")));

  expect(thread(d, s.handle).replies.map((r) => r.blocks.map((b) => b.text).join("")))
    .toEqual(["before", "and then I did", "after"]);
});

test("editing a reply that does not exist refuses loudly", () => {
  const s = seed(["only reply"]);
  expect(() => buildEditReply(s.doc, AUTHOR, s.replyAlloc, s.handle, "999.bm9wZQ", para("x")))
    .toThrow(/reply block not found/);
});

// An empty edit is an emptied reply, not a deleted one -- retraction is a different verb with
// a different reading (`deleted`), and an edit must not quietly become one.
// THE EDIT PATH AND THE BLOCK KIND. `buildEditReply` deliberately PRESERVES the reply's first
// marker (that is what makes it an edit and not a repost), so a `blockType` mark anchored to
// that marker OUTLIVES the splice: without retiring it, editing a list reply into a paragraph
// leaves the first block silently still a list item. ADR 019 is the mechanism — the stale claim
// is retired BY NAME, never overwritten by a competing claim (mark resolution among live adds is
// pidCompare LWW, so "write a newer one" is a lottery, not an overwrite).
test("editing a list reply into a paragraph clears the surviving marker's kind", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle,
    [{ text: "was a list", spans: [], kind: "list-item" }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  expect(thread(d, s.handle).replies[0]!.blocks[0]!.kind, "fixture: it really is a list item")
    .toBe("list-item");

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, para("now a paragraph")));

  const block = thread(d, s.handle).replies[0]!.blocks[0]!;
  expect(block.text).toBe("now a paragraph");
  expect(block.kind, "the surviving marker must not keep its old kind").toBe("paragraph");
});

// The other direction: no claim existed on the surviving marker, so one must be ADDED. A
// retirement pass alone would leave this reading "paragraph" forever.
test("editing a paragraph reply into a list sets the surviving marker's kind", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle, [{ text: "plain", spans: [] }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  expect(thread(d, s.handle).replies[0]!.blocks[0]!.kind, "fixture: it starts as a paragraph")
    .toBe("paragraph");

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle,
    [{ text: "now a list", spans: [], kind: "list-item" }]));

  expect(thread(d, s.handle).replies[0]!.blocks[0]!.kind).toBe("list-item");
});

// `blockType` is not the only claim anchored to the surviving marker: a fenced block also carries
// `lang`, and a task item `checked`. Retiring only the kind would leave a paragraph wearing a
// `lang` of "python" — invisible in `kind`, and read straight back out by `readReplies`.
test("editing a code reply into a paragraph clears its lang too", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle,
    [{ text: "x = 1", spans: [], kind: "code", lang: "python" }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  expect(thread(d, s.handle).replies[0]!.blocks[0]!.lang, "fixture: the lang landed").toBe("python");

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, para("just prose now")));

  const block = thread(d, s.handle).replies[0]!.blocks[0]!;
  expect(block.kind).toBe("paragraph");
  expect(block.lang, "a paragraph must not keep the fence's language").toBeUndefined();
});

// ADR 019's named gate, applied to the edit path: THE EDITOR SORTS BELOW THE AUTHOR. Re-typing
// within one kind means the new claim competes with the old one at the same offset and type, and
// among LIVE adds the winner is pidCompare-max — agent name FIRST. So a same-agent fixture (which
// every other test in this file uses) passes on a competing `addMark` alone and proves nothing.
// "cc/peer" < "julian", so here the new claim CANNOT outrank the old: only retirement by name
// makes the edit land. Same construction as retract-honesty.test.ts.
test("an editor that sorts below the author still flips the task item's checked state", () => {
  expect(EDITOR < AUTHOR, "fixture: the editor really does sort below the author").toBe(true);
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle,
    [{ text: "ship it", spans: [], kind: "task-list-item", checked: false }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  expect(thread(d, s.handle).replies[0]!.blocks[0]!.checked, "fixture: unchecked").toBe(false);

  const editorAlloc = createAllocator(EDITOR, 900);
  d = apply(d, buildEditReply(d, EDITOR, editorAlloc, s.handle, replyHandle,
    [{ text: "ship it", spans: [], kind: "task-list-item", checked: true }]));

  const block = thread(d, s.handle).replies[0]!.blocks[0]!;
  expect(block.kind).toBe("task-list-item");
  expect(block.checked).toBe(true);
});

// The same rank hazard on `blockType` itself: a low-ranking editor re-typing a list item into a
// blockquote. Without retirement the author's `list-item` claim outranks the editor's new one.
test("an editor that sorts below the author still re-types the block", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle,
    [{ text: "a point", spans: [], kind: "list-item" }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;

  const editorAlloc = createAllocator(EDITOR, 900);
  d = apply(d, buildEditReply(d, EDITOR, editorAlloc, s.handle, replyHandle,
    [{ text: "a quote", spans: [], kind: "blockquote" }]));

  expect(thread(d, s.handle).replies[0]!.blocks[0]!.kind).toBe("blockquote");
});

// EMISSION IS EVERY BLOCK'S, not just the surviving marker's. Continuation markers are freshly
// minted by the splice, so nothing carries their kind unless this path writes one — the edit path
// re-typed block 0 and left 1..n as prose.
//
// WHY THIS ONE IS SAME-AGENT, when the two rank tests above are deliberately cross-agent: rank
// only decides a contest, and a freshly minted marker has no prior claim to contest. The failure
// mode here is "no `blockType` mark at all", which no pidCompare ranking can rescue or mask, so a
// same-agent fixture discriminates perfectly. Cross-agent would also actively measure the wrong
// thing — see the known-limit pin below, where an editor minting continuations under its own
// agent splits the reply in two before kinds are ever read.
//
// MIXED KINDS on purpose: a fix that stamped one kind across the whole reply would pass a
// uniform-list fixture.
test("an edit gives every block its kind, not just the surviving first one", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle, [{ text: "was one paragraph", spans: [] }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, [
    { text: "one", spans: [], kind: "list-item" },
    { text: "two", spans: [], kind: "list-item" },
    { text: "x = 1", spans: [], kind: "code", lang: "python" },
    { text: "ship it", spans: [], kind: "task-list-item", checked: true },
    { text: "and prose", spans: [] },
  ]));

  const reply = thread(d, s.handle).replies[0]!;
  expect(thread(d, s.handle).replies, "still ONE reply").toHaveLength(1);
  expect(reply.handle, "and still the same one").toBe(replyHandle);
  expect(reply.blocks.map((b) => b.text)).toEqual(["one", "two", "x = 1", "ship it", "and prose"]);
  expect(reply.blocks.map((b) => b.kind), "EVERY block, not just block 0")
    .toEqual(["list-item", "list-item", "code", "task-list-item", "paragraph"]);
  // The second mark on a CONTINUATION marker: the half that would be forgotten first.
  expect(reply.blocks[2]!.lang, "a continuation code block carries its lang").toBe("python");
  expect(reply.blocks[3]!.checked, "a continuation task item carries its checked state").toBe(true);
});

// THE UNTOUCHED SAVE. Task 6's G-9 shape: a reply stored as a two-item list, seeded into an edit
// box and saved back verbatim. An edit that changes nothing must change nothing — with the
// continuation gap in place this came back ["list-item", "paragraph"], silently demoting the
// second item on a save the user did not think of as an edit at all.
test("saving a two-item list reply back unchanged retypes nothing", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  const items: InlinePara[] = [
    { text: "one", spans: [], kind: "list-item" },
    { text: "two", spans: [], kind: "list-item" },
  ];
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle, items));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  const before = thread(d, s.handle).replies[0]!.blocks.map((b) => b.kind);
  expect(before, "fixture: stored as two list items").toEqual(["list-item", "list-item"]);

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, items)); // saved verbatim

  const after = thread(d, s.handle).replies[0]!;
  expect(after.blocks.map((b) => b.text)).toEqual(["one", "two"]);
  expect(after.blocks.map((b) => b.kind), "an untouched save must not retype anything").toEqual(before);
});

// THE PREMISE THAT LICENSES RETIRING ONLY THE FIRST MARKER, made checkable. buildEditReply's
// comment asserts "a continuation marker is replaced by the splice, so its claims go unreachable
// with it" — and the whole asymmetry (retire block 0, merely emit for 1..n) rests on it. If a
// continuation's old claim could survive its marker, every one of these blocks would come back
// still wearing its old kind, and nothing else in this file would notice.
//
// All three BLOCK_MARK_TYPES at once — `blockType`, `lang` and `checked` — because "the marker is
// gone" is a claim about the marker, so it must hold for every mark anchored to it or for none.
test("editing a multi-block reply into plain prose clears EVERY block's kind", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle, [
    { text: "a point", spans: [], kind: "list-item" },
    { text: "x = 1", spans: [], kind: "code", lang: "python" },
    { text: "ship it", spans: [], kind: "task-list-item", checked: true },
  ]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;
  const seeded = thread(d, s.handle).replies[0]!.blocks;
  expect(seeded.map((b) => b.kind), "fixture: three typed blocks")
    .toEqual(["list-item", "code", "task-list-item"]);
  expect([seeded[1]!.lang, seeded[2]!.checked], "fixture: and both second marks landed")
    .toEqual(["python", true]);

  d = apply(d, buildEditReply(d, AUTHOR, alloc, s.handle, replyHandle, [
    { text: "just", spans: [] }, { text: "plain", spans: [] }, { text: "prose", spans: [] },
  ]));

  const blocks = thread(d, s.handle).replies[0]!.blocks;
  expect(blocks.map((b) => b.text)).toEqual(["just", "plain", "prose"]);
  expect(blocks.map((b) => b.kind), "block 0 by retirement, blocks 1..n because their markers died")
    .toEqual(["paragraph", "paragraph", "paragraph"]);
  expect(blocks.map((b) => b.lang), "no orphan lang on any block").toEqual([undefined, undefined, undefined]);
  expect(blocks.map((b) => b.checked), "no orphan checked on any block").toEqual([undefined, undefined, undefined]);
});

// KNOWN LIMIT, pinned rather than fixed — and NOT introduced by the block-kind work: buildEditReply
// has always minted continuation markers through the CALLER's allocator, hence under the caller's
// agent. `opensNewReply`'s third arm ("a block minted by a DIFFERENT agent can never be someone
// else's continuation") therefore fires on them, and a cross-seat edit that grows a reply past one
// block reads back as TWO replies.
//
// Out of scope here: closing it means either touching `opensNewReply` — which this slice must not,
// reply segmentation is deliberately unchanged — or minting continuations under the original
// author's agent, which an allocator cannot do. The kinds themselves are correct on both halves,
// which is this file's subject; the segmentation is not. This pin exists so the limit is visible
// and so anyone who fixes it finds out here.
test("KNOWN LIMIT: a cross-seat edit that grows a reply past one block splits it", () => {
  const s = seed([]);
  const alloc = createAllocator(AUTHOR, 500);
  let d = apply(s.doc, buildReplyRich(s.doc, AUTHOR, alloc, s.handle, [{ text: "was one", spans: [] }]));
  const replyHandle = thread(d, s.handle).replies[0]!.handle;

  const editorAlloc = createAllocator(EDITOR, 900);
  d = apply(d, buildEditReply(d, EDITOR, editorAlloc, s.handle, replyHandle, [
    { text: "one", spans: [], kind: "list-item" },
    { text: "two", spans: [], kind: "list-item" },
  ]));

  const replies = thread(d, s.handle).replies;
  expect(replies, "the continuation is read as a reply of its own").toHaveLength(2);
  // The kinds are right on BOTH halves — the emission this task fixed is agent-blind, and it is
  // only the boundary rule that disagrees about where one reply ends.
  expect(replies.map((r) => r.blocks.map((b) => b.kind))).toEqual([["list-item"], ["list-item"]]);
  expect(replies[0]!.author).toBe(AUTHOR);
  expect(replies[1]!.author).toBe(EDITOR);
});

test("an edit to nothing empties the reply without retracting it", () => {
  const s = seed(["something"]);
  const replyHandle = thread(s.doc, s.handle).replies[0]!.handle;

  const d = apply(s.doc, buildEditReply(s.doc, AUTHOR, s.replyAlloc, s.handle, replyHandle, []));

  const after = thread(d, s.handle);
  expect(after.replies).toHaveLength(1);
  expect(after.replies[0]!.deleted, "an empty edit is not a retraction").toBe(false);
  expect(after.replies[0]!.blocks.map((b) => b.text)).toEqual([""]);
});
