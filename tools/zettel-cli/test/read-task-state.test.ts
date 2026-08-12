import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE READING MUST NOT BE BLIND TO STATE THE RECORD HOLDS. A task item is a list-item marker
// carrying a `checked` mark; the write path (append, and the editor's `[ ]` input rule) has always
// stored it, and `--markdown` has always exported it. The DEFAULT reading dropped it, so an agent
// reading a record saw a human's ticked box as a plain bullet — and then reported, in good faith,
// that the document contained no tasks. That is the measured failure this file exists to prevent:
// absence asserted through an instrument that cannot show presence.
//
// The test asserts BOTH halves deliberately. The record-level assertion proves the state is really
// there, so a later "fix" that made the reading agree with itself by dropping task support on the
// write side would fail here rather than pass quietly.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-task-state-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "- [ ] an open task\n- [x] a finished task\n- a plain bullet"]);

test("the default reading shows task state, not bare bullets", () => {
  const out = zettel(["read", DIR]);
  assert.match(out, /- \[ \] an open task/, "an unchecked task must read as an unchecked box");
  assert.match(out, /- \[x\] a finished task/, "a checked task must read as a checked box");
});

test("a plain list item stays a plain bullet", () => {
  // The box is state, not decoration: an item with no `checked` mark must not grow one.
  const line = zettel(["read", DIR]).split("\n").find((l) => l.includes("a plain bullet"));
  assert.ok(line !== undefined, "the plain bullet must still be read");
  assert.doesNotMatch(line, /\[[ x]\]/, `a non-task item must not render a box: ${JSON.stringify(line)}`);
});

test("--handles --json carries checked state for named writes", () => {
  const rows = zettel(["read", DIR, "--handles", "--json"])
    .split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as Record<string, unknown>);
  const open = rows.find((r) => typeof r["text"] === "string" && (r["text"] as string).includes("an open task"));
  const done = rows.find((r) => typeof r["text"] === "string" && (r["text"] as string).includes("a finished task"));
  const plain = rows.find((r) => typeof r["text"] === "string" && (r["text"] as string).includes("a plain bullet"));
  assert.equal(open?.["checked"], false, "an unchecked task must report checked:false");
  assert.equal(done?.["checked"], true, "a checked task must report checked:true");
  assert.equal("checked" in (plain ?? {}), false, "a plain bullet must report no checked field at all");
});

test("the reading agrees with what the record actually stores", () => {
  // Guards the direction the reading could be "fixed" the wrong way: by writing less.
  const markdown = zettel(["read", DIR, "--markdown"]);
  assert.match(markdown, /- \[ \] an open task/);
  assert.match(markdown, /- \[x\] a finished task/);
});
