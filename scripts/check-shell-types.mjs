#!/usr/bin/env node
// tools/newsprint/web/.shell/** (the current shell, the zoom reading page, the sidebar, the
// conversation level) was typechecked by NOTHING: tools/newsprint/tsconfig.json's
// `"include": ["web/**/*.ts", "web/**/*.tsx"]` looks like it covers all of web/, but a `**`
// glob in a tsconfig `include` does not descend into dot-directories -- `web/.shell/` was
// silently skipped. `npx tsc --noEmit -p tools/newsprint/tsconfig.json --listFiles` never lists
// a single `.shell/` path; found 2026-09-08.
//
// This script is the fix: it runs tsc against tools/newsprint/tsconfig.shell.json (which DOES
// include web/.shell/**), and is itself the thing scripts/typecheck-all.mjs calls -- so ".shell
// is typechecked" is true of the one command this repo treats as "the typecheck"
// (`node scripts/typecheck-all.mjs`), not just of some tsconfig nobody invokes.
//
// RATCHET: as of this script's introduction, .shell/** carries a handful of pre-existing,
// deliberately-not-fixed-here errors (see tools/newsprint/web/.shell/typecheck-baseline.json for
// exactly which ones and why -- all trace back to two structurally incompatible `ShelfDocument`
// interfaces, reconciling which is its own slice). Those are baselined, not hidden: every one is
// named in that file, matched by (file, line, TS code), and the baseline's total may only shrink.
// A NEW error -- anywhere, including a file with zero baseline entries -- fails this script.
//
// WHAT THIS DELIBERATELY DOES NOT DO: weaken the checker to reach green. No `any`, no
// `@ts-expect-error`, no relaxed strict/noUncheckedIndexedAccess for this tree. If baselining an
// error, name it and say why it's hard; that is the whole discipline this file exists to hold.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const shellDir = join(repoRoot, "tools/newsprint/web/.shell");
const tsconfig = "tools/newsprint/tsconfig.shell.json";
const baselinePath = join(shellDir, "typecheck-baseline.json");

// One line of tsc's non-pretty output, e.g.:
//   tools/newsprint/web/.shell/links.ts(200,39): error TS2345: Argument of type ...
const ERROR_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const allowed = new Map(); // "file:line:code" -> entry, for entries actually seen this run
for (const entry of baseline.entries) {
  allowed.set(`${entry.file}:${entry.line}:${entry.code}`, entry);
}

export const runShellTypecheck = () => {
  const res = spawnSync("npx", ["tsc", "--noEmit", "-p", tsconfig], { cwd: repoRoot, encoding: "utf8" });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;

  if (res.error) {
    return { ok: false, summary: `did not run: ${res.error.message}`, detail: output };
  }

  const seenBaselineKeys = new Set();
  const newErrors = [];
  let totalErrors = 0;
  for (const line of output.split("\n")) {
    const match = ERROR_LINE.exec(line);
    if (match === undefined || match === null) continue;
    totalErrors++;
    const [, rawFile, lineNo, , code] = match;
    // rawFile is a path relative to repoRoot (tsc was invoked with cwd: repoRoot); baseline
    // entries are keyed relative to web/.shell/ itself, matching how a human reading that
    // directory would name the file.
    const relFile = relative(shellDir, join(repoRoot, rawFile)).split("\\").join("/");
    const key = `${relFile}:${lineNo}:${code}`;
    if (allowed.has(key)) {
      seenBaselineKeys.add(key);
    } else {
      newErrors.push(line);
    }
  }

  // A tsc that exits nonzero without printing any "error TS" text (crash, OOM, a config it
  // refuses to load) must never read as "0 new errors" -- see typecheck-all.mjs's identical
  // guard and its own comment on why.
  if (res.status !== 0 && totalErrors === 0) {
    return { ok: false, summary: `exited ${res.status} with no "error TS" text -- treated as a failure, not zero errors`, detail: output };
  }

  const staleBaselineKeys = [...allowed.keys()].filter((key) => !seenBaselineKeys.has(key));

  if (newErrors.length > 0) {
    const detail = [
      `${newErrors.length} error(s) not covered by the baseline (${baselinePath}):`,
      ...newErrors.map((line) => `  ${line}`),
      "",
      "Either fix the error, or add a named, noted entry to the baseline (see its own `about`).",
    ].join("\n");
    return { ok: false, summary: `${newErrors.length} new error(s), ${totalErrors} total`, detail };
  }

  const staleNote = staleBaselineKeys.length > 0
    ? ` (${staleBaselineKeys.length} baseline entr${staleBaselineKeys.length === 1 ? "y no longer reproduces" : "ies no longer reproduce"} -- consider pruning: ${staleBaselineKeys.join(", ")})`
    : "";
  return { ok: true, summary: `${totalErrors} known, baselined error(s), 0 new${staleNote}`, detail: null };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runShellTypecheck();
  console.log(`.shell typecheck (${tsconfig}): ${result.summary}`);
  if (result.detail !== null) console.log(result.detail);
  process.exit(result.ok ? 0 : 1);
}
