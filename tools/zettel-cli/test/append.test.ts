import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Absolute paths to the entry script and the tsx loader (same pattern as init-cli.test.ts), so both
// resolve correctly regardless of the invoking process's cwd — `pnpm test` runs from
// tools/zettel-cli/, but `node --test` from the repo root runs from the repo root, and a
// relative "tools/zettel-cli/src/index.ts" only resolves from ONE of those.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

test("G-G1: init then append 'hello' produces readable text", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-g1-")), "record");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "hello"], {
      env: seat("advisor/cli"),
      stdio: "pipe",
    });
    const out = execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "read", dir], {
      env: seat("julian"),
      stdio: "pipe",
    }).toString();
    // Reading strips block prefixes for paragraph but the marker + "hello" both show.
    assert.match(out, /hello/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// G-G4 RE-AIMED by M2.5 Task 6. It pinned M1's boundary — a code fence was refused — and the
// vocabulary slice moved that boundary on purpose. The GATE it was really protecting is
// "a refused append leaves the record untouched", which matters more in an append-only
// record than which construct is refused; so it now fires at the construct M2.5 actually
// refuses, a table, and keeps every other assertion exactly as it was.
test("G-G4: append with a TABLE exits non-zero and writes no txn", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-g4-")), "record");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    const beforeTxns = readdirSync(join(dir, "txns"), { recursive: true }).length;
    let threw = false;
    let stderrText = "";
    try {
      execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "| a | b |\n|---|---|\n| 1 | 2 |"], {
        env: seat("advisor/cli"),
        stdio: "pipe",
      });
    } catch (e) {
      threw = true;
      stderrText = (e as { stderr?: Buffer }).stderr?.toString() ?? "";
    }
    assert.strictEqual(threw, true, "append with a table should throw");
    assert.match(stderrText, /table/i, "the refusal must name what it refused");
    const afterTxns = readdirSync(join(dir, "txns"), { recursive: true }).length;
    assert.strictEqual(afterTxns, beforeTxns, "txn count should not change after rejected append");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-G3 (shape-stability): append('hello') produces identical output across two dirs", () => {
  const dirA = join(mkdtempSync(join(tmpdir(), "zettel-append-g3a-")), "record");
  const dirB = join(mkdtempSync(join(tmpdir(), "zettel-append-g3b-")), "record");
  try {
    // Path A: init + append
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dirA], {
      env: seat("julian"),
      stdio: "pipe",
    });
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dirA, "hello"], {
      env: seat("julian"),
      stdio: "pipe",
    });

    // Path B: init + append (same seat "julian")
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dirB], {
      env: seat("julian"),
      stdio: "pipe",
    });
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "append", dirB, "hello"], {
      env: seat("julian"),
      stdio: "pipe",
    });

    // For byte-comparable structural test, read both and compare.
    const readA = execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "read", dirA], {
      env: seat("julian"),
      stdio: "pipe",
    }).toString();
    const readB = execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "read", dirB], {
      env: seat("julian"),
      stdio: "pipe",
    }).toString();
    assert.strictEqual(readA, readB, "append outputs should be identical across two dirs");
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});
