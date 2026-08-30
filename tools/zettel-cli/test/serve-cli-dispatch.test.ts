import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THIS FILE TESTS ARGUMENT ROUTING for `zettel serve`, not `serve-dispatch.test.ts`'s subject
// (the record-summons-the-agent webhook). It proves that the three ways to call `zettel serve`
// wrong are caught at the dispatch site in index.ts BEFORE any launchctl or filesystem side
// effect runs -- `zettel serve bogus`, `zettel serve install --port <n>`/`--status`/`--stop`, and
// `zettel serve --port <not-a-number>`.
//
// The install/uninstall HAPPY paths are deliberately absent here. `cmdServeInstall`/
// `cmdServeUninstall` are wired at the dispatch site with no injection seam (real `launchctl`,
// real ~/Library/LaunchAgents) -- driving them end-to-end through `index.ts` would mutate the
// developer's actual login items. Their logic is unit-tested with injected `launchctl`/
// `launchAgentsDir` in `serve-install.test.ts`; the end-to-end happy path is Julian's runsheet
// (spec § 11), run by a hand that owns the machine it changes.
//
// Every case here exits non-zero before doing anything, so a real HOME/launchctl in the
// environment is still harmless -- but XDG_* are sandboxed into a temp dir anyway, on the same
// belt-and-braces principle the rest of this suite uses: a wrongly-routed invocation (one this
// gate exists to catch) must not be able to touch real state either.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const sandboxEnv = (): NodeJS.ProcessEnv => {
  const root = mkdtempSync(join(tmpdir(), "zettel-serve-dispatch-"));
  return {
    ...process.env,
    ZETTEL_AGENT: "julian",
    ZETTEL_NO_BROWSER: "1",
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
  };
};

const runServe = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "serve", ...args], {
    cwd: CLI_DIR,
    env: sandboxEnv(),
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

test("zettel serve bogus -- an unknown positional is a usage error, not a subcommand", () => {
  const r = runServe(["bogus"]);
  assert.notEqual(r.status, 0, `expected non-zero exit; got status ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
  assert.match(r.stderr, /^usage: zettel serve /u, `expected the serve usage page on stderr:\n${r.stderr}`);
});

test("zettel serve install --port <n> -- the subcommand rejects the flags a bare serve takes", () => {
  const port = runServe(["install", "--port", "5"]);
  assert.notEqual(port.status, 0, `expected non-zero exit; got status ${port.status}\nstdout:${port.stdout}\nstderr:${port.stderr}`);
  assert.match(port.stderr, /^usage: zettel serve /u, `expected the serve usage page on stderr:\n${port.stderr}`);

  const status = runServe(["install", "--status"]);
  assert.notEqual(status.status, 0, `expected non-zero exit; got status ${status.status}\nstdout:${status.stdout}\nstderr:${status.stderr}`);
  assert.match(status.stderr, /^usage: zettel serve /u, `expected the serve usage page on stderr:\n${status.stderr}`);

  const stop = runServe(["install", "--stop"]);
  assert.notEqual(stop.status, 0, `expected non-zero exit; got status ${stop.status}\nstdout:${stop.stdout}\nstderr:${stop.stderr}`);
  assert.match(stop.stderr, /^usage: zettel serve /u, `expected the serve usage page on stderr:\n${stop.stderr}`);
});

test("zettel serve --port abc -- refuses a non-numeric port with the exact sentence, no prefix stutter", () => {
  const r = runServe(["--port", "abc"]);
  assert.notEqual(r.status, 0, `expected non-zero exit; got status ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
  assert.equal(
    r.stderr.trim(),
    `zettel: zettel serve: --port must be a non-negative integer, not "abc". Nothing was started.`,
  );
  // The top-level `main().catch` prefix is "zettel: " exactly once -- this message names the verb
  // ("zettel serve: ...") rather than repeating the top-level prefix, so "zettel: zettel: " never
  // appears.
  assert.ok(!r.stderr.includes("zettel: zettel: "), `prefix stutter in:\n${r.stderr}`);
});
