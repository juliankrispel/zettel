import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServeInstall, cmdServeUninstall, LAUNCHD_LABEL, plistPathFor, type InstallOpts } from "../src/serve-install.ts";
import { cliEntry, spawnArgsFor } from "../src/paths.ts";

interface Fixture extends InstallOpts { readonly calls: string[][]; readonly lines: string[]; }
const fixture = (env: NodeJS.ProcessEnv = {}): Fixture => {
  const calls: string[][] = [];
  const lines: string[] = [];
  return {
    launchAgentsDir: mkdtempSync(join(tmpdir(), "serve-install-")),
    // `print` models a service that is already gone -- the ordinary case once bootout has returned
    // and the job has exited. The race test below overrides it to say "still here" for a while.
    launchctl: (args) => {
      calls.push([...args]);
      return args[0] === "print" ? { status: 113, detail: "Could not find service" } : { status: 0, detail: "" };
    },
    sleep: () => {},
    log: (l) => { lines.push(l); },
    env, uid: 501, platform: "darwin",
    calls, lines,
  };
};

test("gate 4: install writes the unit — every plist key asserted — and bootstraps it", () => {
  const f = fixture({ XDG_CONFIG_HOME: "/tmp/xdg-config" });
  cmdServeInstall(f);
  const plist = readFileSync(plistPathFor(f), "utf8");
  assert.match(plist, new RegExp(`<string>${LAUNCHD_LABEL}</string>`, "u"));
  // The exact spawn story ensureServer uses — one story about how this package starts itself.
  for (const arg of [process.execPath, ...spawnArgsFor(cliEntry()), "serve", "--no-browser"]) {
    assert.ok(plist.includes(`<string>${arg}</string>`), `ProgramArguments carries ${arg}`);
  }
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/u);
  // Spec § 6: the receipt names the port it will claim (fixture has no serve.json → default 9388).
  assert.match(f.lines.join("\n"), /starts at login on port 9388, restarts on crash, and re-checks itself every 300s\./u);
  // Crash-only KeepAlive: --stop keeps meaning stop; adoption's exit 0 stands the unit down.
  assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/u);
  // The heartbeat that closes adoption's supervision hole (spec § 5/§ 6 pin).
  assert.match(plist, /<key>StartInterval<\/key>\s*<integer>300<\/integer>/u);
  assert.match(plist, /<key>StandardOutPath<\/key>\s*<string>[^<]*serve\.log<\/string>/u);
  assert.match(plist, /<key>StandardErrorPath<\/key>\s*<string>[^<]*serve\.log<\/string>/u);
  // XDG stamping: present iff set at install time.
  assert.match(plist, /<key>XDG_CONFIG_HOME<\/key>\s*<string>\/tmp\/xdg-config<\/string>/u);
  assert.doesNotMatch(plist, /XDG_STATE_HOME/u, "unset vars are not stamped");
  assert.deepEqual(f.calls, [
    ["bootout", `gui/501/${LAUNCHD_LABEL}`],
    ["print", `gui/501/${LAUNCHD_LABEL}`],
    ["bootstrap", "gui/501", plistPathFor(f)],
  ]);
});

test("gate 4: install twice converges — same plist bytes, bootout-then-bootstrap each time", () => {
  const f = fixture();
  cmdServeInstall(f);
  const first = readFileSync(plistPathFor(f), "utf8");
  cmdServeInstall(f);
  assert.equal(readFileSync(plistPathFor(f), "utf8"), first);
  assert.equal(f.calls.length, 6, "reinstall is the restart: it bounces the unit again");
});

test("gate 4: a bootout failure on install is tolerated (nothing loaded yet); a bootstrap failure throws, naming launchctl's own words", () => {
  const f = fixture();
  let n = 0;
  const failing: Fixture = { ...f, launchctl: (args) => { f.calls.push([...args]); n++; return n === 1 ? { status: 3, detail: "Boot-out failed: 3: No such process" } : { status: 5, detail: "Bootstrap failed: 5: Input/output error" }; } };
  assert.throws(() => cmdServeInstall(failing), /Bootstrap failed: 5/u);
});

test("gate 4: uninstall boots out and removes; uninstall twice reports and exits clean", () => {
  const f = fixture();
  cmdServeInstall(f);
  f.calls.length = 0;
  cmdServeUninstall(f);
  assert.equal(existsSync(plistPathFor(f)), false);
  assert.deepEqual(f.calls, [["bootout", `gui/501/${LAUNCHD_LABEL}`]]);
  assert.match(f.lines.join("\n"), /stops the host it was running/u);
  f.calls.length = 0; f.lines.length = 0;
  cmdServeUninstall(f); // absence is an answer, not an error
  assert.deepEqual(f.calls, [], "nothing installed: launchctl is not consulted");
  assert.match(f.lines.join("\n"), /no login item is installed/u);
});

test("install refuses off-darwin with the systemd sentence", () => {
  const f: Fixture = { ...fixture(), platform: "linux" };
  assert.throws(() => cmdServeInstall(f), /the login item is launchd, macOS only for now\. The Linux story is a systemd --user unit behind this same command — a named follow-up, not a missing thought\./u);
});

// THE RACE THAT TOOK THE HOST DOWN (2026-09-10). `launchctl bootout` returns once it has signalled the
// job, not once it has exited; the service stays registered until then, and a bootstrap in that window
// fails with "Bootstrap failed: 5: Input/output error" and leaves nothing loaded. It never shows on a
// first install -- nothing to boot out -- only on reinstall, which this command documents as the way
// to restart. The fake below models a job that takes three polls to go away, and refuses a bootstrap
// that arrives while it is still registered, exactly as launchctl does.
test("install waits for bootout's teardown before bootstrapping, so a reinstall does not race it", () => {
  const calls: string[][] = [];
  let registered = true;
  let polls = 0;
  let slept = 0;
  cmdServeInstall({
    launchAgentsDir: mkdtempSync(join(tmpdir(), "serve-install-race-")),
    env: {}, uid: 501, platform: "darwin", log: () => {},
    sleep: () => { slept++; },
    launchctl: (args) => {
      calls.push([...args]);
      if (args[0] === "print") {
        if (registered && ++polls >= 3) registered = false; // the job exits during the third poll
        return registered ? { status: 0, detail: "state = running" } : { status: 113, detail: "Could not find service" };
      }
      if (args[0] === "bootstrap" && registered) return { status: 5, detail: "Bootstrap failed: 5: Input/output error" };
      return { status: 0, detail: "" };
    },
  });
  assert.equal(calls.at(-1)![0], "bootstrap", "it bootstrapped");
  assert.equal(registered, false, "and only once the old service had gone");
  assert.equal(slept, 2, "having waited between the polls that still found it");
});

test("a job that will not go away is waited on for a bounded time, then bootstrap is tried anyway", () => {
  const calls: string[][] = [];
  assert.throws(() => cmdServeInstall({
    launchAgentsDir: mkdtempSync(join(tmpdir(), "serve-install-stuck-")),
    env: {}, uid: 501, platform: "darwin", log: () => {}, sleep: () => {},
    launchctl: (args) => {
      calls.push([...args]);
      if (args[0] === "print") return { status: 0, detail: "state = running" };
      if (args[0] === "bootstrap") return { status: 5, detail: "Bootstrap failed: 5: Input/output error" };
      return { status: 0, detail: "" };
    },
  }), /Bootstrap failed: 5/u, "launchctl's own words still reach the reader");
  assert.equal(calls.filter(([verb]) => verb === "print").length, 50, "bounded, not forever");
});
