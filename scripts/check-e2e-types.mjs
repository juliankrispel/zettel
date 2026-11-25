#!/usr/bin/env node
// tools/newsprint/e2e/** was typechecked by NOTHING. The root solution deliberately excludes
// browser scenes from its package graph; this separate config includes them without adding a
// build reference. scripts/typecheck-all.mjs calls this gate, just as it calls the .shell gate.
//
// RATCHET: matched by (file, line, TS code), using the same shape and vocabulary as
// check-shell-types.mjs. A NEW error anywhere, including a file with zero baseline entries,
// fails. The baseline total may only shrink; the ceiling below enforces that rule.
//
// WHAT THIS DELIBERATELY DOES NOT DO: weaken the checker to reach green. No `any`, no
// `@ts-expect-error`, no relaxed strict/noUncheckedIndexedAccess. Fix mechanical errors;
// baseline only errors that need thought, with a note saying why each is hard.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const e2eDir = join(repoRoot, "tools/newsprint/e2e");
const tsconfig = "tools/newsprint/tsconfig.e2e.json";
const baselinePath = join(e2eDir, "typecheck-baseline.json");

// One line of tsc's non-pretty output, e.g.:
//   tools/newsprint/e2e/links.ts(200,39): error TS2345: Argument of type ...
const ERROR_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const allowed = new Map(); // "file:line:code" -> entry, for entries actually seen this run
for (const entry of baseline.entries) {
  allowed.set(`${entry.file}:${entry.line}:${entry.code}`, entry);
}

// Zero errors remain after the mechanical fixes. The baseline may not grow.
const MAX_BASELINE_ERRORS = 0;

export const runE2eTypecheck = () => {
  if (baseline.entries.length > MAX_BASELINE_ERRORS) {
    return { ok: false, summary: `baseline grew to ${baseline.entries.length} error(s), maximum ${MAX_BASELINE_ERRORS}`, detail: baselinePath };
  }
  const res = spawnSync("npx", ["tsc", "--noEmit", "-p", tsconfig, "--pretty", "false"], { cwd: repoRoot, encoding: "utf8" });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;

  if (res.error || res.status === null) {
    return { ok: false, summary: `did not run: ${res.error?.message ?? "no exit status"}`, detail: output };
  }

  const seenBaselineKeys = new Set();
  const newErrors = [];
  let totalErrors = 0;
  for (const line of output.split("\n")) {
    const match = ERROR_LINE.exec(line);
    if (match === null) {
      // Global/config diagnostics have no file and cannot match a baseline entry.
      if (/error TS\d+:/.test(line)) {
        totalErrors++;
        newErrors.push(line);
      }
      continue;
    }
    totalErrors++;
    const [, rawFile, lineNo, , code] = match;
    // rawFile is a path relative to repoRoot (tsc was invoked with cwd: repoRoot); baseline
    // entries are keyed relative to e2e/ itself, matching how a human reading that
    // directory would name the file.
    const relFile = relative(e2eDir, join(repoRoot, rawFile)).split("\\").join("/");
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
      "Fix the error; the baseline total may only shrink (see its own `about`).",
    ].join("\n");
    return { ok: false, summary: `${newErrors.length} new error(s), ${totalErrors} total`, detail };
  }

  const staleNote = staleBaselineKeys.length > 0
    ? ` (${staleBaselineKeys.length} baseline entr${staleBaselineKeys.length === 1 ? "y no longer reproduces" : "ies no longer reproduce"} -- consider pruning: ${staleBaselineKeys.join(", ")})`
    : "";
  return { ok: true, summary: `${totalErrors} known, baselined error(s), 0 new${staleNote}`, detail: null };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runE2eTypecheck();
  console.log(`e2e typecheck (${tsconfig}): ${result.summary}`);
  if (result.detail !== null) console.log(result.detail);
  process.exit(result.ok ? 0 : 1);
}
