import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStructuredInput } from "../src/structured-input.ts";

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
