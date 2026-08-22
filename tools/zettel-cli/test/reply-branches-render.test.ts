import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addMark, apply, createAllocator, deserialize, offsetOf, parsePositionId, requireIsland, tx,
  type Doc,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads, IN_REPLY_TO_MARK } from "@zettel/marginalia";
import { readDir } from "../src/doc-io.ts";
import { renderThread, renderThreads } from "../src/reading.ts";
import { Client } from "../../collab-proto/src/client-core.ts";

// Task 7 (reply-branches slice): `read --comments` groups branches through `renderThread` — one
// extra indent level for a branch turn, a pointer suffix on a deep turn, a dangling arm for a
// missing reference, a placeholder for a hidden retracted root. Referenceless records render
// byte-identically (B-G1's rendering arm is re-asserted here from the CLI side, test 3).

registerCommentIsland();

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const record = (): string => {
  const root = mkdtempSync(join(tmpdir(), "zettel-reply-branches-render-"));
  return join(root, "r.zettel");
};

const zettel = (args: readonly string[], agent = "julian"): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: { ...process.env, ZETTEL_AGENT: agent, ZETTEL_NO_BROWSER: "1" },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).toString();

const seedBlock = (dir: string, text: string): string => {
  zettel(["append", dir, text]);
  const rows = zettel(["read", dir, "--handles", "--json"]).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const row = rows.find((r: { text: string }) => r["text"] === text);
  assert.ok(row, `seedBlock: no handle row for '${text}' in ${dir}`);
  return row["handle"];
};

const threadOf = (dir: string, handle: string) => {
  const { baseJson, txns } = readDir(dir);
  const c = new Client("anonymous/read", baseJson, txns);
  return readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
};

// Mints ONE raw `in-reply-to` mark op the way a hostile/foreign writer could -- bypassing
// `buildReplyRich`'s whole-write refusal (B-G12/reply-branches.test.ts test 5) -- so a "missing"
// carrier state (a value naming no boundary this slot ever held) is constructible for this test
// file. Mirrors `packages/marginalia/src/branches-fixture.ts`'s `mintRawInReplyTo`, inlined here
// so this CLI test does not reach into another package's test-only source file.
const mintRawInReplyTo = (
  d: Doc, threadHandle: string, carrierHandle: string, value: string, agentName: string,
): Doc => {
  const threadId = parsePositionId(threadHandle);
  const hit = requireIsland(d, threadId);
  const slot = hit.island.slots["body"]!;
  const off = offsetOf(slot, parsePositionId(carrierHandle))!;
  const alloc = createAllocator(agentName, 0);
  const path = [{ islandId: threadId, slotId: "body" }];
  const markOp = addMark(slot, off, off + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, value, path);
  return apply(d, tx({ origin: "mint-raw-in-reply-to", agent: agentName }, markOp));
};

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("1: 3-turn chain -- one branch, root at 4 spaces, turns at 8, deep turn pointer suffix", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for branches");
  zettel(["comment", dir, block, "root turn"]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const r0 = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;
  zettel(["reply", dir, `reply=${r0}`, "answer"], "advisor/claude");
  const afterR1 = zettel(["read", dir, "--thread", thread]);
  const r1 = [...afterR1.matchAll(/reply=(\S+)/g)].map((m) => m[1]).at(-1)!;
  zettel(["reply", dir, `reply=${r1}`, "follow-up"]);

  const t = threadOf(dir, thread.replace("thread=", ""));
  const rendered = renderThread(t);
  const r2 = t.replies[2]!.handle;

  const expected =
    `● “seed for branches”  thread=${thread.replace("thread=", "")}\n` +
    `    julian: root turn   reply=${r0}\n` +
    `        advisor/claude: answer   reply=${r1}\n` +
    `        julian: follow-up   reply=${r2} ↳ reply=${r1}`;

  assert.equal(rendered, expected);

  // branch turn lines start with 8 spaces; the root reply keeps today's 4.
  const lines = rendered.split("\n");
  assert.equal(lines[1]!.match(/^ */)![0].length, 4, "root reply keeps today's 4-space indent");
  assert.equal(lines[2]!.match(/^ */)![0].length, 8, "first branch turn is at 8 spaces");
  assert.equal(lines[3]!.match(/^ */)![0].length, 8, "deep branch turn is at 8 spaces");
});

test("2: the deep turn's line contains the immediate-target pointer suffix", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for pointer");
  zettel(["comment", dir, block, "root turn"]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const r0 = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;
  zettel(["reply", dir, `reply=${r0}`, "answer"], "advisor/claude");
  const afterR1 = zettel(["read", dir, "--thread", thread]);
  const r1 = [...afterR1.matchAll(/reply=(\S+)/g)].map((m) => m[1]).at(-1)!;
  zettel(["reply", dir, `reply=${r1}`, "follow-up"]);

  const t = threadOf(dir, thread.replace("thread=", ""));
  const rendered = renderThread(t);
  assert.match(rendered, new RegExp(` ↳ reply=${escapeRegExp(r1)}$`, "m"));
});

// Vendored frozen (packages/marginalia/src/fixtures/pre-branches-record.json, "don't pin to
// data you don't own" rule) and captured verbatim from a run against it -- the same expectation
// tools/zettel-cli/test/reply-branches-compat.test.ts pins as B-G1's rendering arm. Re-asserted
// HERE (from this new test file) per the brief's test 3, so the byte-identity guarantee is
// covered by both the dedicated compat gate and this task's own suite.
const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)), "..", "..", "..",
  "packages/marginalia/src/fixtures/pre-branches-record.json",
);
const EXPECTED_RENDERING_FROM_MERGE_BASE =
  "● “Shared”  thread=45.anVsaWFu\n" +
  "    julian: first turn  👍1   reply=47.anVsaWFu\n" +
  "    julian: second turn\n" +
  "    \n" +
  "    with a continuation block   reply=58.anVsaWFu\n" +
  "    advisor/claude: third turn, other seat   reply=0.YWR2aXNvci9jbGF1ZGU\n" +
  "\n" +
  "● [resolved] “prose”  thread=24.YWR2aXNvci9jbGF1ZGU";

test("3: a referenceless record's renderThread output is byte-identical to the vendored B-G1 expectation", () => {
  const doc = deserialize(readFileSync(fixturePath, "utf8"));
  const rendered = renderThreads(readThreads(doc));
  assert.equal(rendered, EXPECTED_RENDERING_FROM_MERGE_BASE);
});

test("4: a missing reference renders an unresolved dangling arm at top level, not indented under any branch", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for missing ref");
  zettel(["comment", dir, block, "root turn"]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const r0 = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;

  const { baseJson, txns } = readDir(dir);
  const c = new Client("julian", baseJson, txns);
  const forged = "999999.anVsaWFu"; // well-formed, never minted -- names no boundary this slot ever held
  const doc = mintRawInReplyTo(c.doc, thread, r0, forged, "mallory");

  const t = readThreads(doc, { showDeleted: true }).find((x) => x.handle === thread.replace("thread=", ""))!;
  const rendered = renderThread(t);

  assert.match(rendered, new RegExp(` ↩ unresolved: reply=${escapeRegExp(forged)}$`, "m"));
  // cardinality: no line is indented under a branch (8+ spaces) -- the only reply is the root,
  // at today's 4-space indent.
  const indentedLines = rendered.split("\n").filter((line) => /^ {8}/.test(line));
  assert.equal(indentedLines.length, 0, "an unresolved reply must not be nested under any branch");
});

test("5: a retracted root (default view) renders the hidden-root placeholder with its turns indented beneath it", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for retracted root");
  zettel(["comment", dir, block, "root turn"]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const r0 = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;
  zettel(["reply", dir, `reply=${r0}`, "answer"], "advisor/claude");
  const afterR1 = zettel(["read", dir, "--thread", thread]);
  const r1 = [...afterR1.matchAll(/reply=(\S+)/g)].map((m) => m[1]).at(-1)!;
  zettel(["retract", dir, r0]);

  // Default view (showDeleted: false) is the point of this test -- the retracted root's own row
  // must be HIDDEN for the placeholder path to fire; `threadOf` above always asks --show-deleted
  // for the other tests' convenience, so this one reads directly.
  const { baseJson, txns } = readDir(dir);
  const c = new Client("anonymous/read", baseJson, txns);
  const t = readThreads(c.doc).find((x) => x.handle === thread.replace("thread=", ""))!;
  const rendered = renderThread(t);

  assert.match(rendered, new RegExp(`\\[retracted by julian\\]  reply=${r0}`));
  const lines = rendered.split("\n");
  const placeholderIdx = lines.findIndex((l) => l.includes("[retracted by julian]"));
  assert.ok(placeholderIdx >= 0, "placeholder line must be present");
  assert.equal(lines[placeholderIdx]!.match(/^ */)![0].length, 4, "placeholder sits at the root's 4-space level");
  const turnLine = lines[placeholderIdx + 1]!;
  assert.equal(turnLine.match(/^ */)![0].length, 8, "the branch's turn is indented beneath the placeholder");
  assert.match(turnLine, new RegExp(`reply=${r1}`));
});
