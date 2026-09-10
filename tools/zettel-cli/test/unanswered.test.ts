import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildAccept, buildReject, buildRecordThread, buildReplyRich, buildRetractReply, buildSuggestion, readThreads } from "@zettel/marginalia";
import { unansweredFor } from "../src/unanswered.ts";
import { registerCommentIsland } from "@zettel/island-comment";

registerCommentIsland();

test("a decided proposal settles its own turn, not later proposer replies or the parent", () => {
  for (const decide of [buildAccept, buildReject]) {
    const proposer = createAllocator("agent/proposer", 100);
    const reader = createAllocator("reader", 1_000);
    let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
    const suggested = buildSuggestion(current, proposer.agent, proposer, 1, 12, "new wording", "@reader Please review.");
    current = apply(current, suggested.txn);
    const opening = readThreads(current)[0]!.replies[0]!.handle;
    assert.deepEqual(unansweredFor(current, reader.agent).map((row) => row.thread), [suggested.handle]);
    current = apply(current, decide(current, reader.agent, reader, suggested.handle));
    assert.deepEqual(unansweredFor(current, reader.agent), [], "the proposal's own turn is settled");
    assert.deepEqual(unansweredFor(current, proposer.agent), [], "a decision does not summon its proposer");
    current = apply(current, buildReplyRich(current, proposer.agent, proposer, suggested.handle,
      [{ text: "@reader Another point.", spans: [] }]));
    assert.deepEqual(unansweredFor(current, reader.agent).map((row) => row.thread), [suggested.handle],
      "a later turn from the same proposer is owed again");
    current = apply(current, buildRetractReply(current, proposer.agent, proposer, suggested.handle, opening));
    assert.deepEqual(unansweredFor(current, reader.agent).map((row) => row.thread), [suggested.handle],
      "retracting the opening note does not turn a later reply into the proposal's own turn");

    const parent = buildRecordThread(current, reader.agent, reader);
    current = apply(current, parent.txn);
    current = apply(current, buildReplyRich(current, reader.agent, reader, parent.handle,
      [{ text: "Discuss this wording.", spans: [] }]));
    const linked = buildSuggestion(current, proposer.agent, proposer, 1, 4, "best", "A parent turn.", { thread: parent.handle });
    current = apply(current, linked.txn);
    const before = unansweredFor(current, reader.agent);
    current = apply(current, decide(current, reader.agent, reader, linked.handle));
    assert.deepEqual(unansweredFor(current, reader.agent).find((row) => row.thread === parent.handle),
      before.find((row) => row.thread === parent.handle), "deciding the child never speaks in its parent");
    assert.ok(before.some((row) => row.thread === parent.handle));
  }
});

// THE COMPLETENESS QUESTION. `watch` says when something arrived and `--since` says what changed
// between two points; neither can say "is anything outstanding". Treating "no new wake" as
// "nothing outstanding" is how a burst of comments loses its tail, which is the defect this
// reading closes. Every gate below asserts on the LIST, because the failure being guarded is a
// silent omission from it -- the one thing a receipt can never show you.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const run = (root: string, args: string[], seat: string | null): { out: string; code: number } => {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  delete env["ZETTEL_AGENT"];
  const argv = seat === null ? args : ["--agent", seat, ...args];
  try {
    return {
      out: execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...argv],
        { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env }),
      code: 0,
    };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
};

const handleOf = (root: string, dir: string, needle: string): string => {
  for (const line of run(root, ["read", dir, "--handles"], "julian").out.split("\n")) {
    const m = /^(\d+\.[A-Za-z0-9_-]+)\s+(.+)$/.exec(line);
    if (m && m[2]!.includes(needle)) return m[1]!;
  }
  throw new Error(`no handle for ${needle}`);
};

const threadOn = (root: string, dir: string, block: string, text: string, seat: string): string => {
  const out = run(root, ["comment", dir, block, text], seat).out;
  const m = /thread (\d+\.[A-Za-z0-9_-]+)/.exec(out);
  assert.ok(m, `no thread handle in: ${out}`);
  return m![1]!;
};

const seeded = (root: string): { dir: string; a: string; b: string; c: string } => {
  const dir = join(root, "rec.zettel");
  run(root, ["init", dir], "julian");
  run(root, ["append", dir, "alpha"], "julian");
  run(root, ["append", dir, "bravo"], "julian");
  run(root, ["append", dir, "charlie"], "julian");
  return {
    dir,
    a: handleOf(root, dir, "alpha"),
    b: handleOf(root, dir, "bravo"),
    c: handleOf(root, dir, "charlie"),
  };
};

const ME = "agent/x";

test("it lists exactly the threads where someone else spoke last and I am involved", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-"));
  try {
    const { dir, a, b, c } = seeded(root);

    // OWED: I replied, then julian did.
    const owed = threadOn(root, dir, a, "julian opens", "julian");
    run(root, ["reply", dir, `thread=${owed}`, "my turn"], ME);
    run(root, ["reply", dir, `thread=${owed}`, "and mine again"], "julian");

    // SETTLED: julian spoke, then I did. Nothing is owed.
    const settled = threadOn(root, dir, b, "julian opens", "julian");
    run(root, ["reply", dir, `thread=${settled}`, "answered"], ME);

    // NOT MINE: a conversation I have never been in.
    threadOn(root, dir, c, "between other people", "julian");

    const out = run(root, ["read", dir, "--unanswered"], ME).out;
    assert.match(out, /^1 unanswered for agent\/x/, out);
    assert.match(out, new RegExp(`thread=${owed}`));
    assert.doesNotMatch(out, new RegExp(`thread=${settled}`), "a thread I answered is not owed");
    assert.equal((out.match(/^thread=/gmu) ?? []).length, 1, "exactly one row, so a silent extra fails too");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mention pulls me into a thread I never replied to, and is marked as one", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-mention-"));
  try {
    const { dir, a } = seeded(root);
    const t = threadOn(root, dir, a, `hey @${ME} look at this`, "julian");
    const out = run(root, ["read", dir, "--unanswered"], ME).out;
    assert.match(out, new RegExp(`thread=${t}`), "being mentioned is being involved");
    assert.match(out, /@you/, "and a mention must be visibly different from merely having joined");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a mention of a LONGER seat name does not pull in a shorter one", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-prefix-"));
  try {
    const { dir, a, b } = seeded(root);
    // `agent/x` is a prefix of `agent/xyz`. A naive substring test reads the second as the first
    // and hands this session someone else's backlog -- silently, since a wrong row looks like a
    // right one.
    const other = threadOn(root, dir, a, `@${ME}yz please look`, "julian");
    const mine = threadOn(root, dir, b, `@${ME} please look`, "julian");
    const out = run(root, ["read", dir, "--unanswered"], ME).out;
    assert.match(out, new RegExp(`thread=${mine}`), "the exact mention is mine");
    assert.doesNotMatch(out, new RegExp(`thread=${other}`), "the longer name is somebody else");
    assert.equal((out.match(/^thread=/gmu) ?? []).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolving a thread takes it off the list", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-resolved-"));
  try {
    const { dir, a } = seeded(root);
    const t = threadOn(root, dir, a, `@${ME} answer me`, "julian");
    assert.match(run(root, ["read", dir, "--unanswered"], ME).out, new RegExp(`thread=${t}`));
    run(root, ["resolve", dir, `thread=${t}`], "julian");
    assert.match(run(root, ["read", dir, "--unanswered"], ME).out, /^nothing unanswered/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zero says so out loud, because an empty stdout reads like a command that failed", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-zero-"));
  try {
    const { dir } = seeded(root);
    const r = run(root, ["read", dir, "--unanswered"], ME);
    assert.equal(r.code, 0);
    assert.match(r.out, /^nothing unanswered for agent\/x/);
    assert.ok(r.out.trim().length > 0, "silence is not an answer");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("it refuses without a seat rather than reporting someone else's backlog as yours", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-seatless-"));
  try {
    const { dir, a } = seeded(root);
    threadOn(root, dir, a, `@${ME} hello`, "julian");
    const r = run(root, ["read", dir, "--unanswered"], null);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /which seat/i);
    assert.doesNotMatch(r.out, /^\d+ unanswered/mu, "it must not have guessed one");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("it is its own reading and says so rather than half-honouring another flag", () => {
  const root = mkdtempSync(join(tmpdir(), "unanswered-mix-"));
  try {
    const { dir } = seeded(root);
    for (const other of ["--comments", "--handles", "--markdown"]) {
      const r = run(root, ["read", dir, "--unanswered", other], ME);
      assert.equal(r.code, 1, `${other} must refuse`);
      assert.match(r.out, /its own reading/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("G10/G12: a record thread mentioning the seat is owed and prints no on: line; one mentioning nobody is not owed", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-unanswered-record-"));
  const dir = join(root, "r.zettel");
  run(root, ["init", dir], "julian");
  run(root, ["append", dir, "Some prose."], "julian");
  const block = handleOf(root, dir, "Some prose");
  const anchored = threadOn(root, dir, block, "please look @agent/x", "julian");
  const mentioned = /thread (\S+)/.exec(run(root, ["post", dir, "record-level: @agent/x what do you think"], "julian").out)![1]!;
  run(root, ["post", dir, "record-level, addressed to nobody"], "julian");
  const out = run(root, ["read", dir, "--unanswered"], "agent/x").out;
  assert.match(out, /^2 unanswered for agent\/x/);
  const rows = out.split("\n\n").slice(1);
  const anchoredRow = rows.find((r) => r.includes(`thread=${anchored}`))!;
  const recordRow = rows.find((r) => r.includes(`thread=${mentioned}`))!;
  assert.match(anchoredRow, /\n  on: "Some prose\."/);
  assert.doesNotMatch(recordRow, /\n  on: /);
  assert.equal(recordRow.trim().split("\n").length, 3, `three lines, no on: line:\n${recordRow}`);
  rmSync(root, { recursive: true, force: true });
});
