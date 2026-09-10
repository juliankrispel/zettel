import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDoc, Client } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { unansweredFor } from "../src/unanswered.ts";
import { owedNotice } from "../src/owed-notice.ts";

// `owedNotice` is a PURE function over a `Doc` -- no I/O, no state -- built entirely on top of
// `unansweredFor` (the record-derived law for "owed" `read --unanswered` already trusts). These
// fixtures are built through the real doors (custodyHandlers/zettelTools/ctxOver/toolNamed),
// mirroring mcp-tools.test.ts's own harness, never a hand-rolled Doc.

registerCommentIsland();

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const ctxOver = (heldRoot: string): McpCtx => {
  const list = (): McpRecordEntry[] => readdirSync(heldRoot)
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(heldRoot, n), custody: "held" as const }));
  return { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
};

const toolNamed = (tools: readonly McpTool[], name: string): McpTool => {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `no tool named ${name}`);
  return tool;
};

const MYSEAT = "cc/owed-test";

/** A held record with `tools`/`ctx`/`dir`, born through the door like every other test in this
 *  suite -- birth itself is not the seat this task is testing, so the founder is a throwaway. */
const freshRecord = async (held: string, name: string): Promise<{ tools: readonly McpTool[]; ctx: McpCtx; dir: string }> => {
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name, seat: "cc/founder" }, ctx);
  return { tools, ctx, dir: join(held, `${name}.zettel`) };
};

const docOf = (dir: string) => {
  const { baseJson, txns } = readDir(dir);
  return loadDoc(baseJson, txns);
};

// ── (a) nothing owed → null ─────────────────────────────────────────────────────────────────

test("owedNotice: nothing owed to this seat is null", async () => {
  const held = tmp("owed-none-");
  const { tools, ctx, dir } = await freshRecord(held, "no-debt");
  await toolNamed(tools, "zettel_append").call({ record: "no-debt", markdown: "a plain paragraph, nothing owed.", seat: "julian" }, ctx);

  const doc = docOf(dir);
  assert.equal(owedNotice(doc, MYSEAT, "no-debt"), null);
});

// ── (b) one owed thread → exact singular sentence with author, excerpt and handle ────────────

test("owedNotice: one owed thread renders the exact singular sentence", async () => {
  const held = tmp("owed-one-");
  const { tools, ctx, dir } = await freshRecord(held, "one-owed");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "one-owed", markdown: "first block for the owed test", seat: "julian" }, ctx)) as { appended: string[] };
  const blockHandle = appended.appended[0]!;

  await toolNamed(tools, "zettel_comment").call(
    { record: "one-owed", handle: blockHandle, text: `please check this @${MYSEAT}`, seat: "julian" }, ctx);

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 1, "fixture sanity: exactly one owed thread");
  const replyHandle = readThreads(doc).find((t) => t.handle === owed[0]!.thread)!.replies[0]!.handle;

  const expected = `⚠ 1 unanswered in one-owed — julian, "please check this @${MYSEAT}" (reply=${replyHandle})`;
  assert.equal(owedNotice(doc, MYSEAT, "one-owed"), expected);
});

// ── (c) three owed → plural count, and the notice names ONE example turn, deterministically ──

test("owedNotice: three owed threads count as 3 and the notice names one example turn", async () => {
  const held = tmp("owed-three-");
  const { tools, ctx, dir } = await freshRecord(held, "three-owed");

  for (const label of ["one", "two", "three"]) {
    const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
      { record: "three-owed", markdown: `block ${label} for the owed test`, seat: "julian" }, ctx)) as { appended: string[] };
    await toolNamed(tools, "zettel_comment").call(
      { record: "three-owed", handle: appended.appended[0]!, text: `comment ${label} @${MYSEAT}`, seat: "julian" }, ctx);
  }

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 3, "fixture sanity: exactly three owed threads");
  const shown = owed[owed.length - 1]!;
  const replyHandle = readThreads(doc).find((t) => t.handle === shown.thread)!.replies[0]!.handle;

  const notice = owedNotice(doc, MYSEAT, "three-owed");
  assert.match(notice!, /^⚠ 3 unanswered in three-owed — /);
  assert.doesNotMatch(notice!, /newest/, "the notice no longer claims to name THE newest turn");
  assert.equal(
    notice,
    `⚠ 3 unanswered in three-owed — julian, "comment three @${MYSEAT}" (reply=${replyHandle})`,
  );
});

// ── (d) the cap holds against an oversized mention ────────────────────────────────────────────

test("owedNotice: the excerpt cap holds against a nine-paragraph mention, cut on a word boundary", async () => {
  const held = tmp("owed-cap-");
  const { tools, ctx, dir } = await freshRecord(held, "big-mention");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "big-mention", markdown: "a block worth commenting on, at length", seat: "julian" }, ctx)) as { appended: string[] };

  // Several paragraphs of prose, well over 1000 characters, joined with blank lines so the
  // rendered reply text carries real newlines (comments.ts joins ReplyBlocks with "\n").
  const paragraph = "This is a long paragraph of unbounded prose that a member wrote into a mention, " +
    "on and on with more words than any door should ever carry automatically into a model's context. ";
  const paragraphs = Array.from({ length: 8 }, () => paragraph);
  const longText = `hello @${MYSEAT}, here is a lot to read:\n\n${paragraphs.join("\n\n")}`;
  assert.ok(longText.length >= 1000, "fixture sanity: the mention is oversized");
  assert.ok(longText.includes("\n"), "fixture sanity: the mention carries real newlines");

  await toolNamed(tools, "zettel_comment").call(
    { record: "big-mention", handle: appended.appended[0]!, text: longText, seat: "julian" }, ctx);

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 1);
  assert.ok(owed[0]!.lastText.length >= 1000, "fixture sanity: the raw owed text is really oversized");

  const notice = owedNotice(doc, MYSEAT, "big-mention");
  assert.ok(notice !== null);
  const excerptMatch = /julian, "(.*)" \(reply=/su.exec(notice!);
  assert.ok(excerptMatch, `no excerpt found in: ${notice}`);
  const excerpt = excerptMatch![1]!;

  assert.ok(excerpt.length <= 121, `excerpt is ${excerpt.length} chars, expected <= 121: ${JSON.stringify(excerpt)}`);
  assert.ok(excerpt.endsWith("…"), `excerpt must end with an ellipsis when cut: ${JSON.stringify(excerpt)}`);
  assert.doesNotMatch(excerpt, /\n/u, "the excerpt must never carry a raw newline into the notice");
  // Cut on a word boundary: strip the trailing ellipsis and the excerpt must not end mid-word,
  // i.e. the character right after the excerpt's un-ellipsized text in the source is a word
  // boundary (space) or the excerpt is the exact prefix up to a space.
  const withoutEllipsis = excerpt.slice(0, -1);
  const flatSource = longText.replace(/\s+/gu, " ").trim();
  assert.ok(flatSource.startsWith(withoutEllipsis), "the excerpt must be a real prefix of the flattened source");
  const nextChar = flatSource[withoutEllipsis.length];
  assert.ok(nextChar === undefined || nextChar === " ", "the cut must land on a word boundary, not mid-word");
});

// ── (e) per-seat, never record-wide: a seat owed nothing here while another seat is owed ─────

test("owedNotice: is per-seat -- a seat with nothing owed gets null even though another seat is owed in the SAME record", async () => {
  const held = tmp("owed-per-seat-");
  const { tools, ctx, dir } = await freshRecord(held, "shared-record");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "shared-record", markdown: "a block for the per-seat test", seat: "julian" }, ctx)) as { appended: string[] };
  await toolNamed(tools, "zettel_comment").call(
    { record: "shared-record", handle: appended.appended[0]!, text: `only @${MYSEAT} is owed here`, seat: "julian" }, ctx);

  const doc = docOf(dir);
  assert.ok(unansweredFor(doc, MYSEAT).length > 0, "fixture sanity: MYSEAT really is owed");
  assert.equal(unansweredFor(doc, "cc/bystander").length, 0, "fixture sanity: the bystander is really not owed");

  assert.notEqual(owedNotice(doc, MYSEAT, "shared-record"), null);
  assert.equal(owedNotice(doc, "cc/bystander", "shared-record"), null, "the notice is per-seat, never a record-wide alarm");
});

// ── (f) answering the owed turn makes it null again, with nothing cleared anywhere (derived) ──

test("owedNotice: answering the owed turn makes it null again -- derived, nothing to clear", async () => {
  const held = tmp("owed-answer-");
  const { tools, ctx, dir } = await freshRecord(held, "answer-clears");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "answer-clears", markdown: "a block to be answered", seat: "julian" }, ctx)) as { appended: string[] };
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "answer-clears", handle: appended.appended[0]!, text: `hey @${MYSEAT} answer this`, seat: "julian" }, ctx)) as { thread: string };

  assert.notEqual(owedNotice(docOf(dir), MYSEAT, "answer-clears"), null, "owed before answering");

  await toolNamed(tools, "zettel_reply").call(
    { record: "answer-clears", handle: commented.thread, markdown: "answering now", seat: MYSEAT }, ctx);

  assert.equal(owedNotice(docOf(dir), MYSEAT, "answer-clears"), null, "nothing owed once this seat spoke last");
});

// ── (g) the attribution shape survives: every non-null notice matches the quoted-speech frame ─
// (amended: the `newest:` qualifier is dropped -- spec §2's "newest" and "record's own order
// (never claimed time)" clauses contradicted each other, since document/anchor order cannot
// honestly claim recency across threads. The count still says how many; the named turn is an
// example, not a claim about which is newest. The `<author>, "<excerpt>"` quoted-speech framing
// is unchanged and remains load-bearing.)

test("owedNotice: the <author>, \"...\" attribution shape is pinned, with no `newest` recency claim", async () => {
  const held = tmp("owed-shape-");
  const { tools, ctx, dir } = await freshRecord(held, "shape-check");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "shape-check", markdown: "a block for the shape test", seat: "julian" }, ctx)) as { appended: string[] };
  await toolNamed(tools, "zettel_comment").call(
    { record: "shape-check", handle: appended.appended[0]!, text: `shape check @${MYSEAT}`, seat: "julian" }, ctx);

  const notice = owedNotice(docOf(dir), MYSEAT, "shape-check");
  assert.ok(notice !== null);
  assert.match(notice!, /— julian, "/, "the quoted-speech attribution shape (spec §2) must survive verbatim");
  assert.doesNotMatch(notice!, /newest/, "the notice must never claim to name THE newest turn");
});

// ── (new) the pick is deterministic: the same doc and seat produce the same notice every time ─

test("owedNotice: the pick is deterministic -- repeated calls over the same doc and seat agree", async () => {
  const held = tmp("owed-determinism-");
  const { tools, ctx, dir } = await freshRecord(held, "determinism-check");

  for (const label of ["alpha", "beta", "gamma"]) {
    const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
      { record: "determinism-check", markdown: `block ${label}`, seat: "julian" }, ctx)) as { appended: string[] };
    await toolNamed(tools, "zettel_comment").call(
      { record: "determinism-check", handle: appended.appended[0]!, text: `${label} needs @${MYSEAT}`, seat: "julian" }, ctx);
  }

  const doc = docOf(dir);
  const first = owedNotice(doc, MYSEAT, "determinism-check");
  const second = owedNotice(doc, MYSEAT, "determinism-check");
  const third = owedNotice(doc, MYSEAT, "determinism-check");
  assert.ok(first !== null);
  assert.equal(second, first, "a repeated call over the identical doc/seat must not flicker");
  assert.equal(third, first, "three calls, three identical results");

  // Same guarantee across a FRESH Doc built from the same on-disk record (not just the same
  // in-memory object) -- the pick is a property of the record, not of one materialized instance.
  const reloaded = docOf(dir);
  assert.equal(owedNotice(reloaded, MYSEAT, "determinism-check"), first, "a freshly reloaded Doc agrees too");
});

// ── (review fix) the cut is a CODE POINT boundary, never a raw UTF-16 code-unit slice ────────
//
// `cap` (120) counts UTF-16 code units. A supplementary-plane character -- any emoji -- is two
// of them, so a blind `slice(0, cap)` can land between a high and low surrogate, leaving a lone,
// unpaired surrogate in the excerpt: not well-formed UTF-16, and it serializes as a mangled byte
// sequence into JSON. Reviewer's repro: a 119-character no-space run, then an emoji landing
// exactly on the cap boundary, then more no-space prose -- flat.slice(0, 120) used to cut clean
// through the emoji's surrogate pair.

test("owedNotice: a surrogate pair sitting on the cap boundary is never split -- the excerpt stays well-formed UTF-16", async () => {
  const held = tmp("owed-surrogate-");
  const { tools, ctx, dir } = await freshRecord(held, "surrogate-check");
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "surrogate-check", markdown: "a block for the surrogate-pair test", seat: "julian" }, ctx)) as { appended: string[] };

  // 119 no-space characters, then an emoji (U+1F600, a real supplementary-plane surrogate pair)
  // landing exactly where the 120-char cap falls, then more no-space prose. The mention is
  // appended well after this run so it never shifts where the emoji falls in the flattened text.
  const longText = `${"y".repeat(119)}😀${"z".repeat(50)} plain trailing prose mentions @${MYSEAT} here`;
  await toolNamed(tools, "zettel_comment").call(
    { record: "surrogate-check", handle: appended.appended[0]!, text: longText, seat: "julian" }, ctx);

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 1, "fixture sanity: exactly one owed thread");

  const notice = owedNotice(doc, MYSEAT, "surrogate-check");
  assert.ok(notice !== null);
  const excerptMatch = /— julian, "(.*)" \(reply=/su.exec(notice!);
  assert.ok(excerptMatch, `no excerpt found in: ${notice}`);
  const excerpt = excerptMatch![1]!;

  assert.ok(excerpt.length <= 121, `excerpt is ${excerpt.length} chars, expected <= 121: ${JSON.stringify(excerpt)}`);
  // Well-formedness: no lone (unpaired) surrogate anywhere in the excerpt, and the excerpt
  // survives a UTF-8 round trip -- either check alone catches exactly the reviewer's repro.
  const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
  assert.doesNotMatch(excerpt, LONE_SURROGATE, `excerpt must never carry an unpaired surrogate: ${JSON.stringify(excerpt)}`);
  assert.equal(
    Buffer.from(excerpt, "utf8").toString("utf8"), excerpt,
    "the excerpt must survive a UTF-8 round trip -- a lone surrogate would not",
  );
});

// ── (g) a RECORD-scoped mention is owed and renders the same sentence, no anchor consulted ──

test("owedNotice: a record-scoped mention renders the same sentence shape (record-scoped-threads G16)", async () => {
  const held = tmp("owed-record-");
  const { dir } = await freshRecord(held, "rec-owed");
  const { baseJson, txns } = readDir(dir);
  const author = new Client("julian", baseJson, txns);
  const { file, handle } = author.recordThread("post");
  const reply = author.replyMarkdown(handle, `for the whole record @${MYSEAT}`, "post", undefined, [MYSEAT]);
  writeTxn(dir, file);
  writeTxn(dir, reply);

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 1);
  assert.equal(owed[0]!.scope, "record");
  const replyHandle = readThreads(doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  const expected = `⚠ 1 unanswered in rec-owed — julian, "for the whole record @${MYSEAT}" (reply=${replyHandle})`;
  assert.equal(owedNotice(doc, MYSEAT, "rec-owed"), expected);
});
