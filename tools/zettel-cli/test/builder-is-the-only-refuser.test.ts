import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Task 9: the per-verb mutation table's instrument. Every migrated write path (this slice
// migrated `append/markdown`, `append/blocks`, `revise/flags`, `revise/batch` onto the canonical
// builder(s) — see docs/superpowers/audits/2026-08-15-builder-refusal-table.md) must refuse a
// vocabulary/addressing violation THROUGH the builder, never through a private branch the verb
// kept for itself. This file is a liveness gate: green today, and — per the audit's mutation
// round — every row here reddens when its builder's refusal is silenced. That mutation is not
// re-applied by CI; it was applied once by hand, all four rows were confirmed to redden, and the
// mutation was reverted. See the audit doc for the exact mutation and its results.
//
// Task 4 (structured-writes slice two) joined `reply`, `answer`, `comment` to this table. Their
// choke point is `validateReplyBlocks` (packages/marginalia/src/comments.ts:404-451), reached
// through `Client.replyMarkdown`/`replyBlocks` (tools/collab-proto/src/client-core.ts) from all
// three CLI doors. Mutation: `if (!REPLY_BLOCK_KIND_SET.has(kind))` at comments.ts:410 (1 match
// for that exact anchor, confirmed by `grep -c` before editing) rewritten to
// `if (false && !REPLY_BLOCK_KIND_SET.has(kind))`, silencing the "unsupported kind" refusal.
// Observed red-set: exactly `reply`, `answer`, `comment` — `pass 4 / fail 3` (all four slice-one
// rows stayed green; nothing else moved). Restored with `git checkout --
// packages/marginalia/src/comments.ts`, diffed byte-identical to HEAD afterward.
//
// That mutation round almost lied: this worktree's `node_modules` (root, tools/zettel-cli,
// tools/collab-proto, packages/marginalia — whole-directory symlinks, not the usual per-package
// `@zettel/*` mirror) pointed at the PRIMARY checkout, so the first two mutation attempts edited
// this worktree's comments.ts and saw the CLI keep refusing with the exact unmutated message —
// the primary's copy, unaffected, was what actually ran. Fixed by converting
// tools/zettel-cli/node_modules, tools/collab-proto/node_modules, and
// packages/marginalia/node_modules from whole-directory symlinks into real directories holding
// per-package `@zettel/*` links into THIS worktree (root node_modules left alone: it holds no
// `@zettel` entries, so third-party sharing with the primary is harmless). Verified with
// `realpath` landing inside the worktree before trusting the red-set above. See
// AGENTS.md § "Worktrees And Branches" and the `worktree-stale-node-modules` memory — this
// instance is a new variant (whole-dir symlinks, not missing per-package links) worth flagging
// for tasks 5-12, which will hit the same trap the moment they mutate another package.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-builder-refuser-")), "record.zettel");
  cli(["init", dir]);
  return dir;
};

const rows = (dir: string): Array<Record<string, string>> =>
  cli(["read", dir, "--handles", "--json"]).toString().trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const seededBlock = (dir: string, text: string): { handle: string; reading: string } => {
  cli(["append", dir, text]);
  const row = rows(dir).find((r) => r["text"] === text);
  assert.ok(row, `seeded block '${text}' has no reading in ${dir}`);
  return { handle: row!["handle"]!, reading: row!["reading"]! };
};

// Seed a block, open a thread on it with a plain comment, and return the thread handle by
// scraping `read --comments` — the same `thread=<handle>` token the characterization harness's
// $THREAD substitution reads (test/characterization-harness.ts).
const seedThread = (dir: string): string => {
  const { handle } = seededBlock(dir, "seed for a thread");
  cli(["comment", dir, handle, "opening comment"]);
  const out = cli(["read", dir, "--comments"]).toString();
  const m = /\bthread=(\S+)/.exec(out);
  assert.ok(m, `seedThread: no thread= handle in 'read --comments' output for ${dir}`);
  return m![1]!;
};

// One row per path THIS SLICE migrated onto the canonical builder. The other CLI/browser paths
// in docs/superpowers/audits/2026-08-15-builder-refusal-table.md are slice two's — their gate
// cells are deliberately blank, not omitted.
const MIGRATED: ReadonlyArray<{ readonly path: string; readonly run: (dir: string) => void }> = [
  {
    path: "append/markdown",
    // `refuseTables` (tools/collab-proto/src/client-core.ts) refuses BEFORE the markdown parser
    // ever runs, because the parser has no table construct and would flatten it into prose —
    // by the time `validateForAppend` saw anything, there would be nothing left to refuse.
    run: (dir) => { cli(["append", dir, "| a | b |\n|---|---|"]); },
  },
  {
    path: "append/blocks",
    // `validateBlocks` (tools/zettel-cli/src/block-input.ts) refuses an unsupported marker kind
    // before any op is minted.
    run: (dir) => { cli(["append", "--blocks", "-", dir], { input: '[{"kind":"nonsense","text":"x"}]' }); },
  },
  {
    path: "revise/flags",
    // `quotedTarget` (tools/zettel-cli/src/structured-writes.ts) — shared verbatim by both
    // revise doors — refuses when `--old` does not occur in the frozen reading.
    run: (dir) => {
      const { handle, reading } = seededBlock(dir, "alpha beta gamma");
      cli(["revise", "--reading", reading, "--old", "nowhere", "--new", "x", dir, handle]);
    },
  },
  {
    path: "revise/batch",
    // Same `quotedTarget`, reached through `cmdBatchRevise` instead of `cmdSurgicalRevise` —
    // the two doors calling the identical function, not two copies of the same check.
    run: (dir) => {
      const { handle, reading } = seededBlock(dir, "alpha beta gamma");
      cli(["revise", "--reading", reading, "--batch", "-", dir], {
        input: JSON.stringify([{ block: handle, old: "nowhere", new: "x" }]),
      });
    },
  },
  {
    path: "reply",
    // `validateReplyBlocks` (packages/marginalia/src/comments.ts) refuses a heading beat's
    // unsupported kind before the reply's op is minted.
    run: (dir) => { const t = seedThread(dir); cli(["reply", dir, t, "# heading beat"]); },
  },
  {
    path: "answer",
    // Same `validateReplyBlocks`, reached through the answer door instead of reply.
    run: (dir) => { const t = seedThread(dir); cli(["answer", dir, t, "# heading beat"]); },
  },
  {
    path: "comment",
    // Same `validateReplyBlocks`, reached for a comment's opening reply (buildComment mints the
    // thread unconditionally, but the opening reply's blocks still go through this validator).
    run: (dir) => { const b = seededBlock(dir, "prose").handle; cli(["comment", dir, b, "# heading opener"]); },
  },
];

for (const { path, run } of MIGRATED) {
  test(`${path} refuses through the canonical builder, not a private branch`, () => {
    const dir = init();
    try {
      assert.throws(() => run(dir), /Nothing was written\./);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
