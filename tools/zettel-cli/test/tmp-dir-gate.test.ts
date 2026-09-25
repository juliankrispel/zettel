import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * A RATCHET, NOT A BAN.
 *
 * 166 files called `mkdtempSync(join(tmpdir(), …))` bare and none removed what they made: the
 * machine's temp reached 73,508 entries (2.1 GB), one run leaked 1,242, and the CLI suite
 * eventually hung rather than ran. Banning the call outright would have meant migrating 166 files
 * in one pass — the shape that produces the defect nobody is looking for — so instead the files
 * that have not migrated yet are named in `scripts/tmp-dir-allowlist.json`.
 *
 * A file ON the list may call it. A file NOT on the list may not, and is told `tmpDirFor`. A file
 * that migrates comes OFF the list in the same commit. So this gate is green the day it lands and
 * can only ever get stricter.
 *
 * THE LIST IS ASSERTED EXACTLY, never by count: a count lets someone add one caller and remove
 * another and stay green, which is the ratchet quietly slipping. Same shape as the `loadDoc(`
 * fence.
 */
const ROOT = new URL("../../../", import.meta.url).pathname;
const ALLOWLIST = join(ROOT, "scripts/tmp-dir-allowlist.json");

const sourcesUnder = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) sourcesUnder(full, out);
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
};

const callersNow = (): string[] => {
  const found: string[] = [];
  for (const base of ["tools", "packages"]) {
    for (const file of sourcesUnder(join(ROOT, base))) {
      // The gate's own text names the call, so it would match itself; read the source, not this file.
      if (file.endsWith("tmp-dir-gate.test.ts")) continue;
      if (readFileSync(file, "utf8").includes("mkdtempSync(")) found.push(relative(ROOT, file));
    }
  }
  return found.sort();
};

test("every bare mkdtempSync caller is on the allowlist, exactly", () => {
  const allowed: string[] = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
  const actual = callersNow();

  const unlisted = actual.filter((f) => !allowed.includes(f));
  assert.deepEqual(unlisted, [], unlisted.length === 0 ? "" :
    `these files call mkdtempSync but are not on scripts/tmp-dir-allowlist.json:\n` +
    unlisted.map((f) => `  ${f}`).join("\n") +
    `\n\nUse tmpDirFor(t, "prefix") from scripts/test-tmp-dir.ts — it removes the directory when the ` +
    `test finishes, on failure as well as success. If you are deliberately adding a bare caller, ` +
    `add the file to the allowlist and say why in the commit.`);

  // THE OTHER DIRECTION, which is what makes it a ratchet: a file that migrated must leave the
  // list. Without this the list only grows and the gate measures nothing after the first migration.
  const stale = allowed.filter((f) => !actual.includes(f));
  assert.deepEqual(stale, [], stale.length === 0 ? "" :
    `these files are on the allowlist but no longer call mkdtempSync — remove them from ` +
    `scripts/tmp-dir-allowlist.json in the commit that migrated them:\n` +
    stale.map((f) => `  ${f}`).join("\n"));
});

test("the allowlist is a shrinking record, and the five heaviest leakers are already off it", () => {
  const allowed: string[] = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
  // Chosen by DIRECTORIES ON DISK from the 2026-09-25 histogram — zettel-char 2,755, one-record
  // 2,018, runners-cfg 1,852, zettel-doors 1,760 — except agent-supervisor, which is here for its
  // 20 call sites, the most of any single file in the repo.
  for (const migrated of [
    "tools/zettel-cli/test/characterization-harness.ts",
    "tools/butler/test/one-record.ts",
    "tools/zettel-cli/test/runners-config.test.ts",
    "tools/zettel-cli/test/seat-doors.test.ts",
    "tools/butler/test/agent-supervisor.test.ts",
  ]) {
    assert.equal(allowed.includes(migrated), false,
      `${migrated} was migrated on 2026-09-25 and must not return to the allowlist`);
  }
});
