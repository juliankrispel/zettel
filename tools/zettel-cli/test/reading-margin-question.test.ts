import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, loadDoc } from "@zettel/collaboration";
import { readThreads, type ReplyInputBlock } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { renderThreads } from "../src/reading.ts";

// Task 7 (margin-questions spec §2/§4/§7 gate 5, "the degradation gate"): `read --comments`
// must render question and ruling turns as plain, honest lines — no crash, no hidden text, on
// a reader with no card machinery at all. Fixtures are built through the REAL doors (`zettel_ask`
// / `zettel_rule`, Tasks 4/5), the same harness `mcp-tools.test.ts` uses (`custodyHandlers` /
// `zettelTools` / `ctxOver` / `toolNamed`), plus `Client.editReplyBlocks` directly for the
// crossed-edit fixture — the same construction `packages/collaboration/src/
// margin-question-crossed-writes.test.ts` (spec gate 6) already proved at the fold level: two
// hosts fork from one snapshot, one edits the still-un-ruled question turn, the other rules it,
// and both writes land in the SAME record (set union), so the ruling's quote and the turn's
// current slate genuinely disagree — not a hand-rolled hostile op.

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

const q = (text: string): ReplyInputBlock => ({ kind: "question", text, spans: [] });
const opt = (text: string, recommended?: boolean): ReplyInputBlock =>
  ({ kind: "option", text, spans: [], ...(recommended ? { recommended: true } : {}) });
const ruling = (text: string, ordinal: number): ReplyInputBlock =>
  ({ kind: "ruling", text, spans: [], ordinal });

test("read --comments: a ruled question turn and a crossed-edit one both read as plain honest lines, with no hidden block text", async () => {
  const held = tmp("reading-margin-question-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);

  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");

  // Open a thread the same way mcp-tools.test.ts's threadFixture does: grow the birth block
  // through a raw Client, then zettel_comment (a real door) to get a thread= handle.
  const grown = readDir(dir);
  const author = new Client("cc/host-fixture", grown.baseJson, grown.txns);
  writeTxn(dir, author.append("The first line of the notebook.", "test/fixture"));
  const read1 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  const blockHandle = read1.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "notebook", handle: blockHandle, text: "kickoff", seat: "cc/asker" }, ctx)) as { thread: string };
  const threadHandle = commented.thread;

  // ── Turn A: an ordinary ruled question — zettel_ask then zettel_rule, both real doors, no
  // concurrency. The ruling's quote matches the slate: no honesty suffix.
  const askedA = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"], recommended: 1,
  }, ctx)) as { asked: string; thread: string; options: number };

  await toolNamed(tools, "zettel_rule").call({
    record: "notebook", seat: "julian", handle: askedA.asked, option: 1,
  }, ctx);

  // ── Turn B: the crossed-edit fixture (spec §4/gate 6). Mint the un-ruled question turn
  // through the same door, then fork: host A (the turn's own author, still un-ruled on its own
  // replica) edits option 1's text; host B (never having seen that edit) rules ordinal 1 against
  // the pre-edit slate. Both writes are legal at their own doors; writing both into the SAME
  // record is the set union a synced replica would receive.
  const askedB = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Merge now, or later?", options: ["Merge now", "Merge later"],
  }, ctx)) as { asked: string; thread: string; options: number };

  const snapshot = readDir(dir);
  const hostA = new Client("cc/asker", snapshot.baseJson, snapshot.txns); // same seat as askedB's own author
  const editFile = hostA.editReplyBlocks(
    threadHandle, askedB.asked,
    [q("Merge now, or later?"), opt("Merge now"), opt("Merge next week")], // option 1's text changes
    "asker-edit", Date.now(),
  );
  const hostB = new Client("julian", snapshot.baseJson, snapshot.txns);
  const rulingFile = hostB.replyBlocks(
    threadHandle, [ruling("Merge later", 1)], "ruler", Date.now(), askedB.asked,
  );
  writeTxn(dir, editFile);
  writeTxn(dir, rulingFile);

  const merged = readDir(dir);
  const doc = loadDoc(merged.baseJson, merged.txns);
  const threads = readThreads(doc);
  const threadRow = threads.find((t) => t.handle === threadHandle)!;

  const out = renderThreads(threads);

  // ── Question turn: the sentence, then each option as `  - <text>`, `(recommended)` on the
  // flagged one only.
  assert.match(out, /Ship it now, or wait\?/);
  // `  - <text>` (two-space dash): the option's OWN prefix, ahead of whatever indent the
  // enclosing turn/branch adds — matched without anchoring to line-start for that reason.
  // Each is its own physical line, but not necessarily the LAST line of the turn (the final
  // block also carries the trailing `reply=` metadata on the same line) — anchor at the start
  // of the option's own content, not end-of-line.
  assert.match(out, /  - Ship now\n/, "the un-recommended option carries no suffix");
  assert.match(out, /  - Wait a week \(recommended\)/, "the flagged option is suffixed");

  // ── Ruling turn A: quote matches the slate — no honesty suffix.
  assert.match(out, /ruled: "Wait a week" \(option 1\)/);
  const rulingALine = out.split("\n").find((l) => l.includes('ruled: "Wait a week"'))!;
  assert.doesNotMatch(rulingALine, /have since changed/, "a matching ruling reads with no testimony suffix");

  // ── Ruling turn B: the crossed-edit case — the ruling's OWN quote ("Merge later"), never the
  // edited slate's text ("Merge next week"), plus the honesty suffix.
  assert.match(
    out,
    /ruled: "Merge later" \(option 1\) — the options have since changed/,
    "the fold's testimony law (spec §4), carried into the plain-text reader",
  );
  assert.doesNotMatch(out, /Merge next week.*ruled/, "the stale ruling never re-resolves against the edited slate");

  // The edited slate itself IS visible, honestly, as the turn's own current option text.
  assert.match(out, /  - Merge next week/);

  // ── The no-hidden-text half of the degradation gate: every block's own text appears
  // somewhere in the rendering — no reader (old or new) loses information silently.
  for (const reply of threadRow.replies) {
    for (const block of reply.blocks) {
      assert.ok(
        out.includes(block.text),
        `block text ${JSON.stringify(block.text)} (kind ${block.kind}) must appear somewhere in read --comments output`,
      );
    }
  }

  // No crash: the render function returned a string covering both turns without throwing —
  // already proven by reaching this line, restated as an explicit assertion for the gate.
  assert.equal(typeof out, "string");
});
