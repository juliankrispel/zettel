import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";

// Absolute paths to the entry script and the tsx loader (same pattern as init-cli.test.ts), so both
// resolve correctly regardless of the invoking process's cwd — `pnpm test` runs from
// tools/zettel-cli/, but `node --test` from the repo root runs from the repo root, and a
// relative "tools/zettel-cli/src/index.ts" only resolves from ONE of those.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

test("G-G5: append after reload mints ids above the range-token high-water for its seat", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-reload-")), "record.zettel");
  const advisor = "cc/append-reload";
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "first"], {
      env: seat(advisor),
      stdio: "pipe",
    });
    const preFiles = (readdirSync(join(dir, "txns"), { recursive: true }) as unknown as string[]).filter(
      (f) => f.endsWith(".json") && f.startsWith(advisor + "."),
    );
    const preHigh = nextCounterFor(preFiles, advisor);
    assert.strictEqual(preHigh > 0, true, "preHigh should be greater than 0");
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "second"], {
      env: seat(advisor),
      stdio: "pipe",
    });
    const postFiles = (readdirSync(join(dir, "txns"), { recursive: true }) as unknown as string[]).filter(
      (f) => f.endsWith(".json") && f.startsWith(advisor + "."),
    );
    // The newest file's range starts >= preHigh.
    const newest = postFiles.find((f) => !preFiles.includes(f))!;
    assert.ok(newest, "should have a new file after second append");
    const range = newest.replace(`${advisor}.`, "").replace(".json", "");
    const [from] = range.split("-").map(Number);
    if (from === undefined) throw new Error(`append-reload: ${newest} has no valid counter range`);
    assert.strictEqual(from >= preHigh, true, `from (${from}) should be >= preHigh (${preHigh})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
