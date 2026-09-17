import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCommentIsland } from "@zettel/island-comment";
import { foldBranches, readThreads } from "@zettel/marginalia";
import { readDir } from "../src/doc-io.ts";
import { Client } from "@zettel/collaboration";

// Task 6 (reply-branches slice): `reply=X` upgrades from courtesy (canonicalize-to-thread only)
// to semantics (RECORD the reference). Five behavioural contracts, asserted from the RECORD (raw
// txn JSON — the `in-reply-to` mark op) and the READING (`readThreads`'s `inReplyTo`) — never
// from a receipt string alone.

registerCommentIsland();

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const record = (): string => {
  const root = mkdtempSync(join(tmpdir(), "zettel-reply-branches-"));
  return join(root, "r.zettel");
};

const zettel = (args: readonly string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: { ...process.env, ZETTEL_AGENT: "julian", ZETTEL_NO_BROWSER: "1" },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const txnFiles = (dir: string): Set<string> => new Set(readdirSync(join(dir, "txns")));

// Every txn file this call minted, in no particular order — a set-difference against a
// before/after snapshot, the same recipe `handles.test.ts`'s wake-file test uses, because
// filenames are seat+counter-range tokens and do not sort chronologically once a range hits two
// digits (`"9-9"` sorts after `"27-27"` lexically).
const newFiles = (dir: string, before: Set<string>): string[] =>
  [...txnFiles(dir)].filter((f) => !before.has(f) && f.endsWith(".json"));

const parseTxn = (dir: string, file: string): { ops: readonly Record<string, unknown>[] } =>
  JSON.parse(readFileSync(join(dir, "txns", file), "utf8"));

// The carrier op this slice mints (packages/marginalia/src/comments.ts, IN_REPLY_TO_MARK =
// "in-reply-to"): `{ op: "mark", markOp: { type: "in-reply-to", value: <target handle>, ... } }`.
const inReplyToValue = (env: { ops: readonly Record<string, unknown>[] }): string | null => {
  for (const op of env.ops) {
    const markOp = op["markOp"] as { type?: string; value?: unknown } | undefined;
    if (op["op"] === "mark" && markOp?.type === "in-reply-to") return markOp.value as string;
  }
  return null;
};

// Picks the block by exact TEXT, not "the first handle line" — a fixture with more than one
// block (test 3 seeds two) makes a positional regex return the wrong one on the second call.
const seedBlock = (dir: string, text: string): string => {
  zettel(["append", dir, text]);
  const rows = zettel(["read", dir, "--handles", "--json"]).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const row = rows.find((r) => r["text"] === text);
  assert.ok(row, `seedBlock: no handle row for '${text}' in ${dir}`);
  return row["handle"];
};

const threadsOf = (dir: string) => {
  const { baseJson, txns } = readDir(dir);
  const c = new Client("anonymous/read", baseJson, txns);
  return readThreads(c.doc, { showDeleted: true });
};

test("1: reply to reply=X mints an in-reply-to mark op, value X, one per beat, all beats same X", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for branches");
  zettel(["comment", dir, block, "Opening remark."]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const target = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;

  const before = txnFiles(dir);
  zettel(["reply", dir, `reply=${target}`, "Beat one.\n---\nBeat two."]);
  const files = newFiles(dir, before);
  assert.equal(files.length, 2, "one txn file per beat");
  for (const file of files) {
    assert.equal(inReplyToValue(parseTxn(dir, file)), target, `${file} must carry in-reply-to=${target}`);
  }
});

test("2: reply to thread=T mints NO in-reply-to op (compat: a reply without reply= stays top-level)", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for compat");
  zettel(["comment", dir, block, "Opening remark."]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;

  const before = txnFiles(dir);
  zettel(["reply", dir, thread, "A top-level follow-up."]);
  const files = newFiles(dir, before);
  assert.equal(files.length, 1);
  assert.equal(inReplyToValue(parseTxn(dir, files[0]!)), null, "thread= must record nothing");

  const t = threadsOf(dir).find((x) => x.handle === thread.replace("thread=", ""));
  assert.ok(t, "thread must still be found in the reading");
  const newest = t!.replies.at(-1)!;
  assert.equal(newest.inReplyTo, undefined, "readThreads must show no carrier for a thread= reply");
});

test("3: answer <wake-file> defaults the reference to the summoning turn, every beat", () => {
  const dir = record();
  zettel(["init", dir]);
  const b1 = seedBlock(dir, "anchor one");
  const b2 = seedBlock(dir, "anchor two");
  const t1 = /thread (\S+)/.exec(zettel(["comment", dir, b1, ""]))![1]!;
  const t2 = /thread (\S+)/.exec(zettel(["comment", dir, b2, ""]))![1]!;

  const beforeWake = txnFiles(dir);
  zettel(["reply", dir, t2, "Opening thread two."]);
  const wakeFile = newFiles(dir, beforeWake)[0]!;
  const summoningTurn = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", t2]))![1]!;

  const before = txnFiles(dir);
  zettel(["answer", dir, wakeFile, "Beat one.\n---\nBeat two."]);
  const files = newFiles(dir, before);
  assert.equal(files.length, 2, "one txn file per beat");
  for (const file of files) {
    assert.equal(inReplyToValue(parseTxn(dir, file)), summoningTurn, `${file} must default to the summoning turn`);
  }
  // untouched by the wake default: t1 stays uninvolved
  assert.doesNotMatch(zettel(["read", dir, "--thread", t1]), /Beat one/);

  const explicitBefore = txnFiles(dir);
  zettel(["answer", dir, `reply=${summoningTurn}`, "Explicit override, same target."]);
  const explicitFiles = newFiles(dir, explicitBefore);
  assert.equal(inReplyToValue(parseTxn(dir, explicitFiles[0]!)), summoningTurn,
    "explicit reply=X on answer must also be honored (not shadowed by wake defaulting)");
});

test("4: the READING groups the branch — readThreads row inReplyTo === X, resolved", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for reading");
  zettel(["comment", dir, block, "Opening remark."]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!;
  const target = /reply=(\S+)/.exec(zettel(["read", dir, "--thread", thread]))![1]!;

  zettel(["reply", dir, `reply=${target}`, "Follow one.\n---\nFollow two."]);
  const t = threadsOf(dir).find((x) => x.handle === thread.replace("thread=", ""))!;
  const [follow1, follow2] = t.replies.slice(-2);
  assert.deepEqual(follow1!.inReplyTo, { value: target, state: "resolved" });
  assert.deepEqual(follow2!.inReplyTo, { value: target, state: "resolved" });
});

test("5: reply to reply=X where X is a forged handle refuses whole-write, and writes no txn file", () => {
  // The CLI's own door-side `requireHandle` (tools/zettel-cli/src/handles.ts) is what actually
  // fires here: `resolveHandle` always derives the JOIN thread FROM the same handle being
  // validated as a reply, so a genuinely foreign/forged `replyTo` can never reach
  // `buildReplyRich`'s own carrier refusal through this door — an unresolvable target refuses at
  // the shared "no THREAD or REPLY ... in this record" branch first, exactly the class
  // `builder-is-the-only-refuser.test.ts`'s `retract` row already documents (a plausible-looking
  // choke the CLI's own door surface makes unconstructible). Confirmed by hand against the
  // pre-Task-6 CLI: identical refusal, unrelated to this task's change.
  const dir = record();
  zettel(["init", dir]);
  const forged = "999999.anVsaWFu"; // well-formed (counter.base64-agent), never minted here
  const before = txnFiles(dir).size;
  assert.throws(
    () => zettel(["reply", dir, `reply=${forged}`, "should refuse"]),
    /no THREAD or REPLY .+ in this record/,
  );
  assert.equal(txnFiles(dir).size, before, "nothing was written");
});

test("5b: buildReplyRich's OWN refusal fires when Client.replyMarkdown is handed a replyTo naming no boundary in this thread (Task 6's new plumbing)", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "seed for the builder refusal");
  zettel(["comment", dir, block, "Opening remark."]);
  const thread = /thread=(\S+)/.exec(zettel(["read", dir, "--comments"]))![1]!.replace("thread=", "");

  const { baseJson, txns } = readDir(dir);
  const c = new Client("julian", baseJson, txns);
  const before = txnFiles(dir).size;
  const forged = "999999.anVsaWFu";
  assert.throws(
    () => c.replyMarkdown(thread, "should refuse", "reply", Date.now(), [], forged),
    /reply: in-reply-to target names no reply in this thread: 999999\.anVsaWFu\. Nothing was written\./,
  );
  assert.equal(txnFiles(dir).size, before, "nothing was written -- the throw happens inside commit(), before any file touches disk");
});

test("CLI replies to branch members retain the reference without a deeper branch", () => {
  const dir = record();
  zettel(["init", dir]);
  const block = seedBlock(dir, "Flat conversation");
  zettel(["comment", dir, block, "Opening question"]);
  const original = threadsOf(dir)[0]!;
  const root = original.replies[0]!.handle;
  zettel(["reply", dir, `reply=${root}`, "First answer"]);
  const middle = threadsOf(dir)[0]!.replies.at(-1)!.handle;
  zettel(["reply", dir, `reply=${middle}`, "Answer to that answer"]);
  const branches = foldBranches(threadsOf(dir)[0]!);
  assert.equal(branches.length, 1);
  assert.equal(branches[0]!.rootHandle, root);
  assert.deepEqual(branches[0]!.turns.map(t => t.pointsAt), [null, middle]);
  const rendered = zettel(["read", dir, "--comments"]);
  const lines = rendered.split("\n").filter(line => /First answer|Answer to that answer/.test(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.match(/^ */)![0].length, lines[1]!.match(/^ */)![0].length);
});
