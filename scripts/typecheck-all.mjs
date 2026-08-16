#!/usr/bin/env node
// Structured-writes-v2, Task 6b fix round 1, Finding 3: the guarantee `envelopeOf` gives ("an
// unstamped write does not compile") is only as real as someone remembering which of several
// `tsc` invocations to run. The root `tsc -b` (package.json's own `typecheck`) only references
// `packages/*` and `tools/newsprint` -- it has never once compiled `tools/collab-proto` (where
// `envelopeOf` itself lives), `tools/zettel-cli`, or `tools/homepage`. This script is the ONE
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
  { label: "root (packages/* + tools/newsprint)", args: ["tsc", "-b", "tsconfig.json"] },
  { label: "zettel-cli", args: ["tsc", "--noEmit", "-p", "tools/zettel-cli/tsconfig.json"] },
  { label: "collab-proto (src+test)", args: ["tsc", "--noEmit", "-p", "tools/collab-proto/tsconfig.json"] },
  { label: "collab-proto (web)", args: ["tsc", "--noEmit", "-p", "tools/collab-proto/web/tsconfig.json"] },
  { label: "homepage (src+test)", args: ["tsc", "--noEmit", "-p", "tools/homepage/tsconfig.json"] },
  { label: "homepage (web)", args: ["tsc", "--noEmit", "-p", "tools/homepage/web/tsconfig.json"] },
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
console.log(`  TOTAL: ${totalErrors} error${totalErrors === 1 ? "" : "s"}`);

if (anyCommandFailedToRun || totalErrors > 0) process.exit(1);
console.log("typecheck-all: clean");
