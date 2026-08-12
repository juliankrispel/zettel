import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE FOOTGUN, END TO END: `zettel read` prints a list item as `  - beta`, so the reading fed back
// into `revise` is the input a person most naturally types. Before the containment guard that
// produced a document whose reading showed the edited block at the END, under a receipt reporting
// only a block count. Both halves are pinned here: the refusal, and the receipt that now names
// position.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-revise-containment-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "- alpha\n- beta\n- gamma"]);
const handleOf = (body: string): string => {
  const row = zettel(["read", DIR, "--handles", "--json"]).split("\n")
    .filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((r) => r["text"] === body);
  assert.ok(row !== undefined, `fixture must contain ${body}`);
  return row["handle"] as string;
};

test("revising a list item with list markdown refuses instead of ejecting it", () => {
  assert.throws(
    () => zettel(["revise", DIR, handleOf("beta"), "- BETA"]),
    /cannot contain/,
  );
  assert.match(zettel(["read", DIR, "--markdown"]), /- alpha\n- beta\n- gamma/, "the reading is untouched");
});

test("an incompatible block type refuses too", () => {
  assert.throws(() => zettel(["revise", DIR, handleOf("beta"), "> QUOTED"]), /cannot contain/);
});

test("plain text still revises a contained item in place", () => {
  zettel(["revise", DIR, handleOf("beta"), "BETA"]);
  assert.match(zettel(["read", DIR, "--markdown"]), /- alpha\n- BETA\n- gamma/);
});

test("the blast-radius receipt names position, not only count", () => {
  // A structural revise at ROOT stays legal; its receipt must say where the replacement landed.
  zettel(["append", DIR, "a root paragraph"]);
  const out = zettel(["revise", DIR, handleOf("a root paragraph"), "## PROMOTED"]);
  assert.match(out, /blast radius:.*at the original block's position/);
});
