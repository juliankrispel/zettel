#!/usr/bin/env node
// Typecheck every package rather than trusting the root build's reference list. The root
// `tsc -b` (package.json's own `typecheck`) only compiles the packages its tsconfig
// references, and a package missing from that list is silently never compiled. This script is
// the ONE command that runs every package's own typecheck script, so "the compiler is the
// gate" stops depending on which of several `tsc` invocations a human happens to type.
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
// `tsc -p` has none of that ceremony and is exactly what this repo's own PEERS.md-documented
// verification commands already use.
const TARGETS = [
  { label: "root (packages/*)", args: ["tsc", "-b", "tsconfig.json"] },
  // The browser specs and Playwright configs, outside the package graph (tsconfig.e2e.json).
  { label: "e2e (packages/*/e2e, playwright.config.ts)", args: ["tsc", "-p", "tsconfig.e2e.json"] },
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
