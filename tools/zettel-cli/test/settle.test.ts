import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// THE STOP GATE. A wake is a doorbell, not a unit of work. The field failure this file pins
// delivered one wake correctly while four threads were waiting; after the first answer, the CLI
// offered a route back to watch and the other three disappeared from the agent's working set.
// `settle` makes stopping an explicit, record-checked act. The human-authored assignment itself
// is still interpreted by the agent; invoking `settle` is its declaration that any such work was
// completed, reported, or explicitly deferred, and the CLI refuses that declaration while a
// conversational turn is observably still owed.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ME = "agent/settlement-loop";

interface RunResult { readonly out: string; readonly code: number }

const run = (root: string, args: readonly string[], seat: string | null): RunResult => {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  delete env["ZETTEL_AGENT"];
  const argv = seat === null ? [...args] : ["--agent", seat, ...args];
  try {
    return {
      out: execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...argv], {
        cwd: root,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
      code: 0,
    };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; status?: number };
    return { out: `${e.stdout ?? ""}${e.stderr ?? ""}`, code: e.status ?? 1 };
  }
};

const txnNames = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[])
    .filter((name) => String(name).endsWith(".json"))
    .map(String)
    .sort();

const blockHandle = (root: string, dir: string, text: string): string => {
  const line = run(root, ["read", dir, "--handles"], "julian").out
    .split("\n")
    .find((candidate) => candidate.includes(text));
  assert.ok(line, `no block handle for ${text}`);
  return line!.split(/\s+/u)[0]!;
};

const openMention = (root: string, dir: string, block: string, label: string): { thread: string; wake: string } => {
  const before = new Set(txnNames(dir));
  const commented = run(root, ["comment", dir, block, `@${ME} ${label}`], "julian");
  assert.equal(commented.code, 0, commented.out);
  const thread = /thread (\S+)/u.exec(commented.out)?.[1];
  assert.ok(thread, commented.out);
  const created = txnNames(dir).filter((name) => !before.has(name));
  assert.equal(created.length, 2, "comment plus opening reply are separate transactions");
  return { thread: thread!, wake: created.at(-1)! };
};

test("a four-thread burst cannot settle after the wake-named thread alone", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-settle-burst-"));
  const dir = join(root, "burst.zettel");
  try {
    assert.equal(run(root, ["init", dir], "julian").code, 0);
    const labels = ["alpha", "bravo", "charlie", "delta"];
    for (const label of labels) assert.equal(run(root, ["append", dir, label], "julian").code, 0);
    const opened = labels.map((label) => openMention(root, dir, blockHandle(root, dir, label), `${label}?`));

    const before = run(root, ["settle", "--json", dir], ME);
    assert.equal(before.code, 10, before.out);
    assert.deepEqual(JSON.parse(before.out), {
      settled: false,
      seat: ME,
      unansweredCount: 4,
      threads: opened.map(({ thread }) => thread),
    });

    const first = run(root, ["answer", dir, opened[0]!.wake, "alpha answered"], ME);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /interaction not settled/i);
    assert.match(first.out, /3 unanswered/);
    assert.doesNotMatch(first.out, /listening again:/, "one answered wake must not be presented as the stop path");

    const afterOne = run(root, ["settle", "--json", dir], ME);
    assert.equal(afterOne.code, 10, afterOne.out);
    assert.equal(JSON.parse(afterOne.out).unansweredCount, 3);

    for (const [index, { thread }] of opened.slice(1).entries()) {
      const reply = run(root, ["reply", dir, thread, `${labels[index + 1]} answered`], ME);
      assert.equal(reply.code, 0, reply.out);
      if (index < 2) assert.match(reply.out, new RegExp(`${2 - index} unanswered`));
      else assert.match(reply.out, /conversation ready to settle/i);
    }

    const done = run(root, ["settle", "--json", dir], ME);
    assert.equal(done.code, 0, done.out);
    assert.deepEqual(JSON.parse(done.out), {
      settled: true,
      seat: ME,
      unansweredCount: 0,
      threads: [],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("settle needs an exact seat and states its conversational limit", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-settle-seat-"));
  const dir = join(root, "seat.zettel");
  try {
    assert.equal(run(root, ["init", dir], "julian").code, 0);
    const anonymous = run(root, ["settle", dir], null);
    assert.equal(anonymous.code, 1, anonymous.out);
    assert.match(anonymous.out, /which seat/i);

    const settled = run(root, ["settle", dir], ME);
    assert.equal(settled.code, 0, settled.out);
    assert.match(settled.out, /conversation settled/i);
    assert.match(settled.out, /explicit declaration/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Row 81: the not-settled headline had TWO templates — `printInteractionReceipt` rendered it from
// `owed.length`, `cmdSettle` from `status.unansweredCount` — two byte-identical literals fed by
// two derivations of the same number. Duplication is not directly observable, so this gate asserts
// the property the duplication threatened: BOTH surfaces say the same sentence for the same state.
// A future edit to one template alone reddens here.
test("the not-settled headline is identical from `answer`'s receipt and from `settle`", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-settle-one-template-"));
  const dir = join(root, "one-template.zettel");
  try {
    assert.equal(run(root, ["init", dir], "julian").code, 0);
    for (const label of ["alpha", "bravo"]) {
      assert.equal(run(root, ["append", dir, label], "julian").code, 0);
    }
    const opened = ["alpha", "bravo"].map((l) => openMention(root, dir, blockHandle(root, dir, l), `${l}?`));

    // Answer one of two: both surfaces must now report exactly "1 unanswered".
    const answered = run(root, ["answer", dir, opened[0]!.wake, "alpha answered"], ME);
    assert.equal(answered.code, 0, answered.out);

    const settled = run(root, ["settle", dir], ME);
    assert.equal(settled.code, 10, settled.out);

    const headline = (out: string): string => {
      const line = out.split("\n").find((l) => l.startsWith("interaction not settled:"));
      assert.ok(line, `no headline in: ${JSON.stringify(out)}`);
      return line;
    };
    assert.equal(headline(answered.out), headline(settled.out));
    assert.equal(headline(settled.out), `interaction not settled: 1 unanswered for ${ME}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
