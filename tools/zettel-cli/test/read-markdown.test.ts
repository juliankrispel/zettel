import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// M2.5 Task 5 — `zettel read --markdown`, the EXIT. Until this verb a document could be
// written into a record and never got out again: the acceptance the whole slice turns on is
// "the next real spec is written in a record and exported to docs/", and there was no export.
//
// The round trips here are the honest test of the vocabulary as a whole — md in through
// `append` (Task 6), out through `fromDoc` + `serialize` (Tasks 4 and 2). If any one of them
// is wrong the text comes back different, which is a far better gate than any of them
// asserted alone.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const run = (args: readonly string[], agent = "advisor/cli"): { stdout: string; stderr: string } => {
  const r = execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat(agent),
    stdio: "pipe",
  });
  return { stdout: r.toString(), stderr: "" };
};

// execFileSync throws away stderr on success, so capture both streams separately when the
// advisory itself is what is under test.
const runBoth = (args: readonly string[], agent = "advisor/cli"): { stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat(agent),
    encoding: "utf8",
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

const freshRecord = (label: string): string => {
  const dir = join(mkdtempSync(join(tmpdir(), `zettel-${label}-`)), "record.zettel");
  run(["init", dir], "julian");
  return dir;
};

test("G-7: a nested list survives md -> record -> md", () => {
  const dir = freshRecord("md-nest");
  run(["append", dir, "- one\n  - deep\n- two\n"]);
  const { stdout } = run(["read", dir, "--markdown"]);
  assert.match(stdout, /- one\n {2}- deep\n- two/);
});

test("an ordered list survives, renumbered from 1", () => {
  const dir = freshRecord("md-ol");
  run(["append", dir, "3. third\n7. seventh\n"]);
  const { stdout } = run(["read", dir, "--markdown"]);
  // G-3: the source numbers are not preserved — a list's numbering is a rendering of its
  // order, not content, so it comes back canonical.
  assert.match(stdout, /1\. third\n2\. seventh/);
});

test("a fenced block with a lang survives the round trip", () => {
  const dir = freshRecord("md-fence");
  run(["append", dir, "```ts\nconst x = 1\nconst y = 2\n```\n"]);
  const { stdout } = run(["read", dir, "--markdown"]);
  assert.match(stdout, /```ts\nconst x = 1\nconst y = 2\n```/);
});

test("blockquote and inline marks survive the round trip", () => {
  const dir = freshRecord("md-inline");
  run(["append", dir, "> quoted **bold** and `code`\n"]);
  const { stdout } = run(["read", dir, "--markdown"]);
  assert.match(stdout, /> quoted \*\*bold\*\* and `code`/);
});

test("--markdown prints the document and nothing else on stdout", () => {
  const dir = freshRecord("md-clean");
  run(["append", dir, "# Title\n\nBody.\n"]);
  const { stdout } = run(["read", dir, "--markdown"]);
  assert.match(stdout, /^# Title\n\nBody\.\n?$/);
});

// --- G-11, the CLI half: what could not be exported is SAID, on stderr ---

test("G-11: a comment thread is reported on STDERR and never reaches stdout", () => {
  const dir = freshRecord("md-skip");
  run(["append", dir, "a sentence worth annotating\n"]);

  // The only way to open a thread from the CLI is a block handle, and `read --handles`
  // is the only verb that prints one. Feed it back rather than hand-building it.
  const handles = run(["read", dir, "--handles"]).stdout;
  const handle = handles.split("\n")
    .map((l) => /^(\d+\.[A-Za-z0-9_-]+)\s+(.+)$/.exec(l))
    .find((m): m is RegExpExecArray => m !== null && m[2] === "a sentence worth annotating")?.[1];
  assert.ok(handle, `expected a block handle in: ${handles}`);
  run(["comment", dir, handle!, "a private remark about the sentence"]);

  const { stdout, stderr } = runBoth(["read", dir, "--markdown"]);
  assert.match(stderr, /not exported \(they remain in the record\)/);
  assert.match(stdout, /a sentence worth annotating/);
  assert.doesNotMatch(stdout, /private remark/);
});

test("G-11: a clean document says NOTHING on stderr — the advisory is not noise", () => {
  const dir = freshRecord("md-quiet");
  run(["append", dir, "just prose\n"]);
  const { stderr } = runBoth(["read", dir, "--markdown"]);
  assert.doesNotMatch(stderr, /not exported/);
});

// --- the PLAIN reading learns the vocabulary too ---

test("the plain reading marks an h2 and numbers an ordered list", () => {
  const dir = freshRecord("md-plain");
  run(["append", dir, "## Sub\n\n1. first\n2. second\n"]);
  const { stdout } = run(["read", dir]);
  assert.match(stdout, /## Sub/, "an h2 must be distinguishable from an h1 in the plain reading");
  // An ordered list read back as bullets would misreport the document it is reading.
  assert.match(stdout, /1\. first/);
  assert.match(stdout, /2\. second/);
});
