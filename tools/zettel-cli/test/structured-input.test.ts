import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readStructuredInput } from "../src/structured-input.ts";

// Absolute file:// URL to the module under test, and the tsx ESM loader, so a spawned child
// process can `import` it regardless of cwd (same pattern test/append.test.ts uses for the CLI
// entry: `pnpm test` runs from tools/zettel-cli/, `node --test` from the repo root runs from
// the repo root, and a relative specifier only resolves from ONE of those).
const SRC_URL = pathToFileURL(
  join(dirname(fileURLToPath(import.meta.url)), "..", "src", "structured-input.ts"),
).href;
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

test("a JSON-looking value refuses and names both spellings", () => {
  for (const value of ['[{"kind":"paragraph"}]', '{"kind":"paragraph"}', '  [1]']) {
    assert.throws(
      () => readStructuredInput(value, "blocks"),
      (err: Error) => {
        assert.match(err.message, /--blocks takes '-' \(stdin\) or a file path/);
        assert.match(err.message, /not JSON on the command line/);
        assert.match(err.message, /Nothing was written\./);
        return true;
      },
    );
  }
});

test("a path is read from disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-structured-input-"));
  try {
    const file = join(dir, "blocks.json");
    writeFileSync(file, '[{"kind":"paragraph","text":"hi"}]');
    assert.equal(readStructuredInput(file, "blocks"), '[{"kind":"paragraph","text":"hi"}]');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing path refuses naming the path and the flag", () => {
  assert.throws(
    () => readStructuredInput("/nope/missing.json", "batch"),
    /zettel: --batch could not read \/nope\/missing\.json/,
  );
});

// `readStructuredInput` is not wired to any CLI flag yet, so calling it in-process would read
// the *test runner's* real fd 0. A child process gets its own fd 0, which we can point at
// whatever we like — a pipe with real content, or (below) something that isn't a readable
// stream at all.
test("'-' reads from stdin", () => {
  const script =
    `import { readStructuredInput } from ${JSON.stringify(SRC_URL)};\n` +
    `process.stdout.write(readStructuredInput("-", "blocks"));`;
  const out = execFileSync(
    "node",
    ["--import", TSX_LOADER, "--input-type=module", "-e", script],
    { input: "hello from stdin", encoding: "utf8" },
  );
  assert.equal(out, "hello from stdin");
});

// Whether readFileSync(0) can throw at all had to be checked, not assumed: against /dev/null or
// a closed fd it just returns "" (EOF), which would make the catch dead code. It DOES throw when
// fd 0 is backed by a directory (EISDIR) — spawnSync can point a child's stdin at an open
// directory fd directly, which is the only way to drive this without changing the reader's
// contract. That makes the catch reachable, and this the test that proves it.
test("a stdin read failure refuses naming the flag", () => {
  const script =
    `import { readStructuredInput } from ${JSON.stringify(SRC_URL)};\n` +
    `try {\n` +
    `  readStructuredInput("-", "batch");\n` +
    `  process.stdout.write("NO THROW");\n` +
    `} catch (err) {\n` +
    `  process.stdout.write(err.message);\n` +
    `}`;
  const dirFd = openSync(dirname(fileURLToPath(import.meta.url)), "r");
  try {
    const result = spawnSync(
      "node",
      ["--import", TSX_LOADER, "--input-type=module", "-e", script],
      { stdio: [dirFd, "pipe", "pipe"], encoding: "utf8" },
    );
    assert.match(result.stdout, /^zettel: --batch - could not read stdin\. Nothing was written\.$/);
  } finally {
    closeSync(dirFd);
  }
});
