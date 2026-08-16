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
