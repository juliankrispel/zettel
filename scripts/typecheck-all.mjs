#!/usr/bin/env node
// Structured-writes-v2, Task 6b fix round 1, Finding 3: the guarantee `envelopeOf` gives ("an
// unstamped write does not compile") is only as real as someone remembering which of several
// `tsc` invocations to run. The root `tsc -b` (package.json's own `typecheck`) only references
// `packages/*` and `tools/newsprint` -- for months it never once compiled the collaboration
// kernel (where `envelopeOf` lives; graduated into the references as packages/collaboration by
// row 76) or `tools/zettel-cli`, which it still does not reference. This script is the ONE
// command that runs every package's own typecheck script, so "the compiler is the gate" stops
// depending on which of six commands a human happens to type.
//
// WHAT THIS DELIBERATELY DOES NOT DO: hide a package's pre-existing errors to stay green. Every
// package here has real, attributable typecheck debt as of this script's introduction (see the
// per-package baseline recorded in Task 6b's own report) -- none of it is this script's to fix,
// and none of it is this script's to hide. It prints every package's real error count and exits
// non-zero if the total is nonzero, exactly like every package's own `typecheck` script already
// does standalone. A command that lies to stay green is the exact failure class this slice is
// about (owner's own words); this script's job is to make the truth reachable in one command,
// not to make the truth pretty.

import { spawnSync } from "node:child_process";
import { runShellTypecheck } from "./check-shell-types.mjs";
import { runE2eTypecheck } from "./check-e2e-types.mjs";

// One entry per project that owns a tsconfig this repo relies on for the door guarantee (or, for
// `root`, a `tsc -b` solution file referencing several). Each target's `tsc` invocation matches
// that package's own `typecheck`/`typecheck:web` script byte-for-byte (see each package.json) --
// this script exists to run them all from one place, not to define a second, divergent way to
// invoke them.
//
// Deliberately `npx tsc -p <config>` directly, NOT `pnpm --filter <name> run <script>`: `pnpm
// --filter` triggers pnpm's own dependency-state check first, which in a worktree can try to
// reinstall and abort with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` in a non-interactive
// shell -- exiting with output that looks like nothing ran rather than a typecheck result. Direct
// `tsc -p` has none of that ceremony and is exactly what this repo's own AGENTS.md-documented
// verification commands already use.
const TARGETS = [
  { label: "root (packages/* incl. collaboration + tools/newsprint)", args: ["tsc", "-b", "tsconfig.json"] },
  { label: "zettel-cli", args: ["tsc", "--noEmit", "-p", "tools/zettel-cli/tsconfig.json"] },
  // collab-proto (src+test) graduated into the root build as packages/collaboration — row 76,
  // 2026-08-28; collab-proto (web) retired with the surface — row 74, 2026-08-23.
];

const countErrors = (output) => (output.match(/error TS\d+/g) ?? []).length;

let totalErrors = 0;
let anyCommandFailedToRun = false;
const results = [];

for (const target of TARGETS) {
  // Every target runs regardless of an earlier target's result -- a `&&` chain would stop at the
  // first red package and hide every count after it, which is exactly the kind of partial truth
  // this script exists to replace.
  const res = spawnSync("npx", target.args, { cwd: process.cwd(), encoding: "utf8" });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  if (res.error || res.status === null) {
    anyCommandFailedToRun = true;
    results.push({ label: target.label, errors: null, note: `did not run: ${res.error?.message ?? "no exit status"}` });
    continue;
  }
  const errors = countErrors(output);
  // A `tsc` that exits nonzero WITHOUT emitting any `error TS` text (a crash, an OOM, a config
  // it refuses to load) must never count as zero errors -- that would let this script report
  // "clean" for a package it never actually finished checking, exactly the lie in-lining this
  // script exists to prevent. `errors` alone cannot see that; the exit status can.
  if (res.status !== 0 && errors === 0) {
    anyCommandFailedToRun = true;
    results.push({ label: target.label, errors: null, note: `exited ${res.status} with no "error TS" text — treated as a failure, not zero errors` });
    continue;
  }
  totalErrors += errors;
  results.push({ label: target.label, errors, note: null });
  if (errors > 0) {
    console.log(`\n---- ${target.label} (${errors} error${errors === 1 ? "" : "s"}) ----`);
    console.log(output.trim());
  }
}

// tools/newsprint/web/.shell/** (2026-09-08 finding: skipped by every existing tsconfig, because
// a `**` include glob does not descend into dot-directories) is its own step, not a TARGETS
// entry, because it is ratchet-aware: a handful of pre-existing errors there are baselined by
// name in tools/newsprint/web/.shell/typecheck-baseline.json, and this step's job is to fail on
// anything NOT in that baseline rather than on the raw tsc error count. See
// scripts/check-shell-types.mjs for the matching rules.
// e2e is deliberately outside the root package graph and uses the same ratchet discipline.
for (const [label, run] of [
  [".shell (tools/newsprint/tsconfig.shell.json, ratcheted)", runShellTypecheck],
  ["e2e (tools/newsprint/tsconfig.e2e.json, ratcheted)", runE2eTypecheck],
]) {
  const result = run();
  if (!result.ok) {
    anyCommandFailedToRun = true;
    results.push({ label, errors: null, note: result.summary });
    console.log(`\n---- ${label} — ${result.summary} ----`);
    if (result.detail !== null) console.log(result.detail);
  } else {
    results.push({ label, errors: 0, note: result.summary });
  }
}

console.log("\n==== typecheck-all summary ====");
for (const r of results) {
  console.log(r.note !== null ? `  ${r.label}: ${r.note}` : `  ${r.label}: ${r.errors} error${r.errors === 1 ? "" : "s"}`);
}
// TOTAL COUNTS ONLY WHAT IS COUNTABLE, AND MUST NEVER READ AS A VERDICT. The ratcheted .shell/e2e
// steps report "N new error(s)" rather than contributing to `totalErrors`, so a run whose ONLY
// failure is a new .shell error used to print "TOTAL: 0 errors" and then exit 1 -- a summary line
// flatly contradicting the exit code, which is how a green-looking summary ends up trusted over
// the status this script actually returns. The verdict line below is the answer; the total is
// just an ingredient.
console.log(`  TOTAL: ${totalErrors} counted error${totalErrors === 1 ? "" : "s"}`);
if (anyCommandFailedToRun) {
  console.log("  ...plus at least one step that failed or could not be counted — see above.");
}

if (anyCommandFailedToRun || totalErrors > 0) {
  console.log("typecheck-all: FAILED");
  process.exit(1);
}
console.log("typecheck-all: clean");
