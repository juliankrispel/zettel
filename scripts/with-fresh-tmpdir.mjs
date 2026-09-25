#!/usr/bin/env node
// Run a test command under a TMPDIR of its own, made at start and removed at exit.
//
// WHY THIS EXISTS. On 2026-09-25 the CLI suite stopped running and started HANGING: twenty minutes
// at 0.01s of CPU, parked in `kevent`, because `mkdtempSync(join(tmpdir(), ...))` was groping a
// machine temp directory holding 73,508 entries (2.1 GB) for a free name. 38,911 of those entries
// matched prefixes our own test sources pass to `mkdtempSync`, across 266 prefixes and 1,279
// families -- every fixture makes a directory and none removes it. ONE RUN LEAKS 1,252 OF THEM, so
// even a freshly emptied machine temp refills to the hang threshold in about thirty runs.
//
// This is the layer that survives someone forgetting. Individual fixtures may still leak; with the
// suite owning its own temp, a leak costs ONE RUN instead of months, and the next person never
// meets the hang whatever the tests do. Cleaning up per fixture (the helper and its grep gate) is
// worth doing and is a separate change -- it keeps the diagnosis readable when a leak happens
// anyway, but it is no longer what stands between the suite and a stall.
//
// The variable reaches CHILDREN, which is the point: the butler and the CLI under test spawn their
// own processes and write their own temp files, and would otherwise keep writing to the machine's.
//
// Usage: node scripts/with-fresh-tmpdir.mjs <command> [args...]

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (argv.length === 0) {
  console.error("with-fresh-tmpdir: a command is required");
  process.exit(2);
}

// The ONE call that still pays the machine temp's size, and it is paid once per suite rather than
// once per fixture. Everything the run creates afterwards lands in a directory with no history.
const home = mkdtempSync(join(tmpdir(), "zettel-suite-"));

let cleaned = false;
/** Remove the run's temp home, reporting what it held. Safe to call more than once. */
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  let left = -1;
  try { left = readdirSync(home).length; } catch { /* already gone */ }
  try {
    rmSync(home, { recursive: true, force: true });
    if (left > 0) console.error(`with-fresh-tmpdir: removed ${left} leaked entr${left === 1 ? "y" : "ies"} from ${home}`);
  } catch (e) {
    // NEVER fail the run over cleanup. A temp directory we could not remove is the problem this
    // script exists to contain, not a reason to turn a green suite red.
    console.error(`with-fresh-tmpdir: could not remove ${home}: ${(e).message}`);
  }
};

const child = spawn(argv[0], argv.slice(1), {
  stdio: "inherit",
  // TMP and TEMP as well as TMPDIR: `os.tmpdir()` reads TMPDIR on POSIX, but tools and any
  // Windows-shaped code read the other two, and a child that picks a different one writes straight
  // back into the machine's temp -- which is exactly the leak this contains.
  env: { ...process.env, TMPDIR: home, TMP: home, TEMP: home },
});

// EXIT, FAILURE AND INTERRUPT ALIKE. A suite abandoned with Ctrl-C is the commonest way a temp home
// would otherwise survive, and it is also when the person is least likely to go and delete it.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    child.kill(sig);
    cleanup();
    // 128 + signal number is the shell's own convention for "died by this signal".
    process.exit(sig === "SIGINT" ? 130 : sig === "SIGTERM" ? 143 : 129);
  });
}
process.on("exit", cleanup);

child.on("error", (e) => {
  console.error(`with-fresh-tmpdir: could not run ${argv[0]}: ${e.message}`);
  cleanup();
  process.exit(127);
});

child.on("close", (code, signal) => {
  cleanup();
  // The command's own verdict, never this wrapper's. A suite that failed must still fail.
  process.exit(signal ? 1 : (code ?? 1));
});
