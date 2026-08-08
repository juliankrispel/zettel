import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, replyToMarkdown, REPLY_BLOCK_KINDS, type ReplyBlockKind } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000);
  return { c, handle };
};

// G-1 + G-3: the defect measured on 2026-08-07, asserted AT THE RECORD.
test("G-1/G-3: a two-item bullet list reaches the record as two list items", () => {
  const { c, handle } = seed();
  c.reply(handle, "- one\n- two", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(blocks.map((b) => b.text), ["one", "two"]);
});

test("blockquote and code reach the record as themselves", () => {
  const { c, handle } = seed();
  c.reply(handle, "> quoted\n\n```\nx = 1\n```", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["blockquote", "code"]);
});

// G-4: whole-write refusal. A "did it throw" assertion would pass a per-block drop; this cannot.
//
// fix-round-1 (2026-08-07): `assert.throws(...)` used to run FIRST and short-circuit the test on
// failure, so the `files().length` assertion below it was never reached under a mutation class
// where the reply throws only AFTER minting (e.g. validation moved to run post-`this.commit(...)`)
// -- that mutation makes `assert.throws` PASS (it did throw) while a txn was still filed, and the
// old test structure could never see that, because node's `assert.throws` never returns control to
// the line after it on failure OR on success in a way that composes with a second independent
// check being reachable regardless. Restructured with try/catch so BOTH properties -- it threw,
// AND nothing was written -- are asserted unconditionally on every run; neither can mask the other.
test("G-4: a heading refuses the WHOLE write, and the record is unwritten", () => {
  const { c, handle } = seed();
  const before = c.files().length;
  let threw = false;
  try {
    c.reply(handle, "ok para\n\n# a heading\n\nalso ok", 1001);
  } catch {
    threw = true;
  }
  assert.equal(threw, true, "the reply call threw");
  assert.equal(c.files().length, before, "no txn was filed");
  // seed() opens the thread via `c.comment()`, which writes no reply of its own (the anchor's
  // commented prose lives in `anchorText`, not `replies`) -- so a correctly whole-write-refused
  // reply leaves `replies` at its true pre-write count, 0, not 1. (The brief's own literal test
  // asserted 1 here; verified against `emptyBody()`/`bodyDocOf` in comments.ts and a direct
  // readThreads() probe -- a fresh thread has zero replies until a reply lands. See task-3-report.)
  assert.equal(readThreads(c.doc).find((t) => t.handle === handle)!.replies.length, 0,
    "no reply was appended -- not one accepted block was kept");
});

// G-5: the message names the offender and the accepted set.
test("G-5: the refusal names the offending block and the accepted set", () => {
  const { c, handle } = seed();
  try {
    c.reply(handle, "# a heading", 1001);
    assert.fail("expected a refusal");
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, /heading/, "names the offending block");
    assert.match(m, /list-item/, "names the accepted set");
  }
});

// G-6: nesting refuses rather than flattening (R-3).
test("G-6: a nested list refuses rather than being silently unindented", () => {
  const { c, handle } = seed();
  assert.throws(() => c.reply(handle, "- one\n  - nested", 1001), /nest|flat/i);
});

// G-8: marks still round-trip through the new parser.
test("G-8: inline marks survive the block parser", () => {
  const { c, handle } = seed();
  c.reply(handle, "plain **bold** here", 1001);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  assert.equal(block.text, "plain bold here");
  assert.ok(block.marks.some((m) => m.type === "bold"));
});

// --- THE CROSS-PRODUCT: a mention inside a typed block -----------------------------------------
//
// `Client.reply` and `Client.editReply` both run `parseMentions(parseMarkdownToParas(md), seats)`.
// Every gate above passes NO seats, so no mention edit is ever produced and `parseMentions`'s
// fast path returns the parsed paragraph untouched; every mention gate elsewhere uses plain
// prose. The cross-product had no coverage at all, and `applyEdits` rebuilt the paragraph from
// `{ text, spans, objects }` alone -- so a mention DEMOTED its own block. Asserted at the record.
test("a mention inside a list item does not demote the item to prose", () => {
  const { c, handle } = seed();
  c.reply(handle, "- hi @advisor/claude\n- plain two", 1001, ["advisor/claude"]);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(blocks[0]!.objects?.map((o) => o.seat), ["advisor/claude"], "the mention still minted");
});

test("a fenced block with a mention keeps BOTH its kind and its lang", () => {
  const { c, handle } = seed();
  c.reply(handle, "```python\nask @advisor/claude\n```", 1001, ["advisor/claude"]);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  assert.equal(block.kind, "code");
  assert.equal(block.lang, "python");
});

test("a task item with a mention keeps its checked state", () => {
  const { c, handle } = seed();
  c.reply(handle, "- [x] done @advisor/claude\n- [ ] not @advisor/claude", 1001, ["advisor/claude"]);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["task-list-item", "task-list-item"]);
  assert.deepEqual(blocks.map((b) => b.checked), [true, false]);
});

// The EDIT door, which is where this bites hardest: a list reply containing an @mention, opened
// and saved with no change at all, must come back as the same list. `replyToMarkdown` re-expands
// the mention to its `@seat` source, so the save path re-mints it -- and that re-mint is exactly
// where the kind used to be dropped.
test("an untouched save of a list reply CONTAINING a mention retypes nothing", () => {
  const { c, handle } = seed();
  c.reply(handle, "- hi @advisor/claude\n- plain two", 1001, ["advisor/claude"]);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(before.blocks.map((b) => b.kind), ["list-item", "list-item"], "fixture");

  c.editReply(handle, before.handle, replyToMarkdown(before.blocks), 1002, ["advisor/claude"]);

  const after = readThreads(c.doc).find((t) => t.handle === handle)!;
  assert.equal(after.replies.length, 1, "boundary intact");
  assert.deepEqual(after.replies[0]!.blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(after.replies[0]!.blocks.map((b) => b.objects?.map((o) => o.seat) ?? []),
    [["advisor/claude"], []], "the mention survived the round trip as an object");
});

// --- THE EDIT PATH, THROUGH THE REAL EMITTER AND THE REAL PARSER -------------------------------
//
// The untouched-save gates that existed before this one were BLIND to the emitter: marginalia's
// (edit-reply.test.ts) hand-builds InlinePara[] and never calls `replyToMarkdown` at all, and
// newsprint's G-9 does call it but only over a UNIFORM bullet list, where every list-adjacency
// rule agrees. A MIXED list is the discriminating fixture: `replyToMarkdown` emitted `- a` and
// `1. b` tight, the parser read the second as the text of a second bullet, and a save that
// changed nothing retyped the ordered item. Both directions, because the emitter's family test
// was symmetric and so is its failure.
test("an untouched save of a bullet-then-ordered list retypes nothing", () => {
  const { c, handle } = seed();
  c.reply(handle, "- a\n\n1. b", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(before.blocks.map((b) => b.kind), ["list-item", "ordered-list-item"], "fixture");

  c.editReply(handle, before.handle, replyToMarkdown(before.blocks), 1002);

  const after = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(after.blocks.map((b) => b.kind), ["list-item", "ordered-list-item"]);
  assert.deepEqual(after.blocks.map((b) => b.text), ["a", "b"]);
});

test("an untouched save of an ordered-then-bullet list retypes nothing", () => {
  const { c, handle } = seed();
  c.reply(handle, "1. a\n\n- b", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(before.blocks.map((b) => b.kind), ["ordered-list-item", "list-item"], "fixture");

  c.editReply(handle, before.handle, replyToMarkdown(before.blocks), 1002);

  const after = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(after.blocks.map((b) => b.kind), ["ordered-list-item", "list-item"]);
  assert.deepEqual(after.blocks.map((b) => b.text), ["a", "b"]);
});

// The control on the fix: a bullet item and a task item ARE one list, and must stay tight --
// separating them would be the same defect with the sign flipped (two lists where the author
// wrote one). This is what stops "put a blank line between any two different kinds".
test("an untouched save of a bullet-plus-task list keeps them one tight list", () => {
  const { c, handle } = seed();
  c.reply(handle, "- a\n- [ ] b", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(replyToMarkdown(before.blocks), "- a\n- [ ] b", "one list, emitted tight");

  c.editReply(handle, before.handle, replyToMarkdown(before.blocks), 1002);

  const after = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.deepEqual(after.blocks.map((b) => b.kind), ["list-item", "task-list-item"]);
  assert.deepEqual(after.blocks.map((b) => b.checked), [undefined, false]);
});

// --- ONE VOCABULARY, AND THE WRITE PATH MUST BACK EVERY WORD IN IT -----------------------------
//
// Spec § 4.4 claims the accepted set has ONE definition from which both the composer's vocabulary
// and the CLI's refusal derive. It did not: `ReplyBlockKind` was a bare union in marginalia and
// `ACCEPTED_REPLY_KINDS` was a second `as const` list in client-core that agreed with it by hand
// (`ReplyBlockKind` was not even imported there). The latent failure that opens is exact: add a
// kind plus a `BLOCK_FEATURE_TO_REPLY_KIND` entry, and it type-checks, opens the composer's
// toolbar and input rule, and lands on `refuseBlock` at Send -- 0b3d770's defect restated inside
// the mechanism built to make it inexpressible.
//
// `REPLY_BLOCK_KINDS` is now the source and `ReplyBlockKind` is `[number]` of it. This TOTAL
// record is what makes the remaining half unconstructible: a kind added to the vocabulary is a
// COMPILE error here until someone writes the markdown that produces it, and then a RED until
// the write path actually stores it. The promise the refusal message makes is kept by a gate.
const MARKDOWN_FOR: Readonly<Record<Exclude<ReplyBlockKind, "paragraph">, string>> = {
  "list-item": "- a",
  "ordered-list-item": "1. a",
  "task-list-item": "- [ ] a",
  "blockquote": "> a",
  "code": "```\na\n```",
};

test("every kind the vocabulary grants is one the write path actually stores", () => {
  for (const kind of REPLY_BLOCK_KINDS) {
    if (kind === "paragraph") continue; // the ground state: reached by writing prose, granted by nobody
    const { c, handle } = seed();
    c.reply(handle, MARKDOWN_FOR[kind], 1001);
    const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
    assert.deepEqual(blocks.map((b) => b.kind), [kind], `'${kind}' is granted, so it must reach the record`);
  }
});

// And the refusal message names exactly that set -- derived, not restated. G-5 asserts the
// message names SOME accepted kind; this asserts it names ALL of them and nothing else, which is
// what makes the message a reading of the format rather than a second opinion about it.
test("the refusal message names exactly the granted vocabulary, in its own order", () => {
  const { c, handle } = seed();
  const granted = REPLY_BLOCK_KINDS.filter((k) => k !== "paragraph");
  try {
    c.reply(handle, "# a heading", 1001);
    assert.fail("expected a refusal");
  } catch (e) {
    assert.match((e as Error).message, new RegExp(`Replies accept paragraphs plus: ${granted.join(", ")}\\.`));
  }
});
