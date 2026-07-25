import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Test 4 (Requirement C's non-negotiable): the OLD gloss-creation path wrote the literal string
// "(new gloss)" into the record as filler while the user hunted the rail for their new gloss.
// Requirement C replaces that with an EMPTY body (`buildGloss(..., "")`), opened immediately in
// edit mode instead. Grep the whole `web/` source tree (excluding the build output and this test
// itself) to pin that the placeholder string never comes back.
test("Test 4: the '(new gloss)' placeholder string appears nowhere in tools/homepage/web/ source", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(here).filter((f) => (f.endsWith(".ts") || f.endsWith(".html")) && f !== "gloss-placeholder.test.ts");
  assert.ok(files.length > 0, "sanity: found source files to scan");
  for (const f of files) {
    const content = readFileSync(join(here, f), "utf8");
    assert.equal(content.includes("(new gloss)"), false, `${f} must not contain the "(new gloss)" placeholder string`);
  }
});
