import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, pid, serialize } from "@zettel/model";

// Absolute paths to the entry script and the tsx loader (same pattern as init-cli.test.ts), so both
// resolve correctly regardless of the invoking process's cwd — `pnpm test` runs from
// tools/zettel-cli/, but `node --test` from the repo root runs from the repo root, and a
// relative "tools/zettel-cli/src/index.ts" only resolves from ONE of those.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

test("G-G1: init then append 'hello' produces readable text", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-g1-")), "record.zettel");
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

test("append prints every block handle created by a multi-block call", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-handles-")), "record.zettel");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    const output = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "# First\n\nSecond"],
      { env: seat("advisor/cli"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = output.trimEnd().split("\n");
    // The txn filename is matched by SHAPE, not spelled out: its counter range depends on how
    // many positions this markdown mints, so an exact literal here would pin an unrelated
    // implementation detail and go red the next time the allocator's arithmetic changes.
    assert.match(lines[0]!, /^appended 2 blocks as advisor\/cli {2}txn=\S+\.json$/, output);

    const printedHandles = lines.slice(1).map((line) => line.trim());
    assert.equal(printedHandles.length, 2, `expected two handles in:\n${output}`);
    assert.ok(printedHandles.every((handle) => handle.startsWith("block=")), output);

    const readings = printedHandles.map((handle) => execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "read", dir, "--block", handle],
      { env: seat("julian"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ));
    assert.match(readings[0]!, /# First/);
    assert.match(readings[1]!, /Second/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("append visibly caps handle output for a forty-block call", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-many-handles-")), "record.zettel");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    const markdown = Array.from({ length: 40 }, (_, index) => `Block ${index + 1}`).join("\n\n");
    const output = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, markdown],
      { env: seat("advisor/cli"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = output.trimEnd().split("\n");
    assert.match(lines[0]!, /^appended 40 blocks as advisor\/cli {2}txn=\S+\.json$/, output);
    assert.equal(lines.length, 12, `expected one summary, ten handles, and one visible cap:\n${output}`);
    assert.ok(lines.slice(1, 11).every((line) => line.startsWith("  block=")), output);
    assert.equal(lines[11], "  … 30 more block handles (read --handles shows all)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("append still writes and reports success when block-handle derivation fails", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-handle-fallback-")), "record.zettel");
  try {
    mkdirSync(join(dir, "txns"), { recursive: true });
    // A lone surrogate is faithful record data but has no canonical PositionId serialization.
    // It makes bodyReadings throw while leaving Client.append and the new seat's txn valid.
    writeFileSync(join(dir, "base.json"), serialize(doc(marker(pid("\uD800", 0), "paragraph"))));

    const output = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "Still lands"],
      { env: seat("advisor/cli"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    // Even on the fallback the caller keeps the one actionable fact — which file was written —
    // because that is what they stage. Only the handles are lost.
    const fallbackLines = output.trimEnd().split("\n");
    assert.match(fallbackLines[0]!, /^appended as advisor\/cli {2}txn=\S+\.json$/, output);
    assert.equal(fallbackLines[1], "  block handles unavailable (append succeeded)", output);
    assert.equal(fallbackLines.length, 2, output);
    const written = (readdirSync(join(dir, "txns"), { recursive: true }) as string[])
      .filter((name) => name.endsWith(".json"));
    assert.equal(written.length, 1, "the append txn must exist despite the display failure");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("append keeps placement on the summary line and prints the placed block handle", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-handle-placement-")), "record.zettel");
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: seat("julian"),
      stdio: "pipe",
    });
    const targetOutput = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", dir, "Target"],
      { env: seat("julian"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const target = targetOutput.match(/^  (block=\S+)$/m)?.[1];
    assert.ok(target, `first append printed no target handle:\n${targetOutput}`);

    const output = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", "--after", target, dir, "Placed"],
      { env: seat("advisor/cli"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = output.trimEnd().split("\n");
    assert.match(
      lines[0]!,
      new RegExp(`^appended 1 block as advisor/cli after ${target.replace("block=", "")}  txn=\\S+\\.json$`),
      output,
    );
    assert.match(lines[1]!, /^  block=\S+$/);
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
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-g4-")), "record.zettel");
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
  const dirA = join(mkdtempSync(join(tmpdir(), "zettel-append-g3a-")), "record.zettel");
  const dirB = join(mkdtempSync(join(tmpdir(), "zettel-append-g3b-")), "record.zettel");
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
