import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, serialize } from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";

// Task 6: every consumer that deserializes AND PROJECTS the live record (via
// @zettel/projection's project()) must register the gloss island's projection
// facet, or projection of a "gloss" island degrades/fails once the migration
// (Task 7) lands gloss islands in site/homepage.zettel/. The CLI is one such
// consumer (cmdRead → project()).
//
// IMPORTANT finding (see task-6-report.md for the full trace): unlike table/
// comment, gloss's projection facet is a pure pass-through — `project()`'s
// generic per-island-type fallback (packages/projection/src/projector.ts,
// "if (facet) ... else { project every slot generically }") already produces
// an IDENTICAL tree for a gloss island whether "gloss" is registered or not,
// because gloss has no custom liveSlots/corrections behavior to diverge from
// that fallback. And the CLI's own text renderer (inlineText in src/index.ts)
// maps *every* island kind to a "🗨" placeholder regardless of type, so no
// registration state changes what `zettel read` prints today either.
// So the meaningful, register-vs-not-register-sensitive assertion here is NOT
// "read's stdout differs" (verified below: it does not, RED or GREEN) — it's
// "the gloss projection facet is actually in the registry after the CLI's
// module top level runs", tested via registration-probe.mjs.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const run = (args: string[]): string =>
  execFileSync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });

// registration-probe.mjs imports the CLI, whose own `stat` verb also prints a JSON line
// to stdout as a side effect — the probe's yes/no verdict is always its LAST line.
const probeRegistered = (dir: string): string => {
  const out = execFileSync("node", ["--import", "tsx", "test/registration-probe.mjs", dir], { cwd: CLI_DIR, encoding: "utf8" });
  const lines = out.trim().split("\n");
  return lines[lines.length - 1]!;
};

const BEFORE = pid("import/md", 0);
const GLOSS_ID = pid("cc", 10);
const AFTER = pid("import/md", 20);

const seedWithGloss = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-cli-gloss-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  const glossBody = doc(marker(pid("cc", 11), "paragraph"), text(pid("cc", 12), "a slip of paper"));
  const record = doc(
    marker(BEFORE, "paragraph"),
    text(pid("import/md", 1), "Before paragraph"),
    glossIsland(GLOSS_ID, glossBody, "gloss"),
    marker(AFTER, "paragraph"),
    text(pid("import/md", 21), "After paragraph"),
  );
  writeFileSync(join(dir, "base.json"), serialize(record));
  return dir;
};

test("reading a record containing a gloss island does not crash and preserves surrounding text", () => {
  const out = run(["read", seedWithGloss()]);
  assert.match(out, /Before paragraph/);
  assert.match(out, /After paragraph/);
  // the island survives projection as an inline placeholder in its containing block —
  // proof project() didn't drop or error on the unregistered/registered "gloss" run.
  assert.match(out, /🗨/);
});

test("zettel stat still loads a gloss-bearing record and emits stable JSON", () => {
  const s = JSON.parse(run(["stat", seedWithGloss()])) as Record<string, unknown>;
  assert.equal(s["txnFiles"], 0);
  assert.ok((s["runs"] as number) >= 5);
});

test("registerGlossIsland is wired into the CLI process (RED before Step 3, GREEN after)", () => {
  assert.equal(probeRegistered(seedWithGloss()), "yes");
});
