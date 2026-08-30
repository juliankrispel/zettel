import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultStateDir } from "./discovery.ts";
import { cliEntry, spawnArgsFor } from "./paths.ts";
import { readServePortChecked } from "./serve-config.ts";

// THE LOGIN ITEM — A DELIBERATE OPERATOR ACT, NEVER A SIDE EFFECT (spec § 6). Exactly two
// things touch the plist: these two subcommands, run by a person. ensureServer never installs,
// no verb installs as a bonus, and the host never installs itself.
//
// KeepAlive is CRASH-ONLY ({SuccessfulExit:false}): --stop keeps meaning stop, and an adoption
// tick's exit 0 stands the unit down. StartInterval is the heartbeat that closes the hole crash-
// only KeepAlive leaves: launchd only watches processes IT is running, and an adoption's clean
// exit ends that job — so the death of a host launchd never owned (one ensureServer spawned
// before login) would otherwise go uncaught until the next login. Every five minutes the unit
// re-runs: a live host means adopt-and-exit-0 in milliseconds with no observable side effect
// (gate 4b); a dead one means a fresh host within the interval.

export const LAUNCHD_LABEL = "com.zettel.serve";
const START_INTERVAL_S = 300;

export type LaunchctlRun = (args: readonly string[]) => { readonly status: number; readonly detail: string };

export interface InstallOpts {
  /** Injected in tests; the real dir is ~/Library/LaunchAgents. */
  readonly launchAgentsDir?: string;
  /** Injected in tests; the real runner shells `launchctl`. */
  readonly launchctl?: LaunchctlRun;
  readonly log?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly uid?: number;
  readonly platform?: NodeJS.Platform;
}

const realLaunchctl: LaunchctlRun = (args) => {
  const r = spawnSync("launchctl", [...args], { encoding: "utf8" });
  return { status: r.status ?? 1, detail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

export const plistPathFor = (opts: InstallOpts = {}): string =>
  join(opts.launchAgentsDir ?? join(homedir(), "Library", "LaunchAgents"), `${LAUNCHD_LABEL}.plist`);

const xml = (s: string): string => s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

const plistFor = (env: NodeJS.ProcessEnv, logPath: string): string => {
  // The exact argv ensureServer spawns — one story about how this package starts itself
  // (paths.ts's own rule). Absolute by construction, which is all launchd's bare environment
  // gets to rely on; a moved node or entry is repaired by re-running install (spec § 7).
  const argv = [process.execPath, ...spawnArgsFor(cliEntry()), "serve", "--no-browser"];
  // Stamped ONLY when set in the installing shell: the login item serves the same config the
  // installing operator was looking at, rather than silently switching to launchd's defaults.
  const xdg = (["XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"] as const)
    .flatMap((k) => { const v = env[k]; return typeof v === "string" && v.trim() !== "" ? [[k, v] as const] : []; });
  const envBlock = xdg.length === 0 ? "" : [
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...xdg.map(([k, v]) => `    <key>${k}</key>\n    <string>${xml(v)}</string>`),
    "  </dict>",
  ].join("\n") + "\n";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StartInterval</key>
  <integer>${START_INTERVAL_S}</integer>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
${envBlock}</dict>
</plist>
`;
};

const requireDarwin = (opts: InstallOpts): void => {
  if ((opts.platform ?? process.platform) !== "darwin") {
    throw new Error(
      "serve install: the login item is launchd, macOS only for now. The Linux story is a " +
      "systemd --user unit behind this same command — a named follow-up, not a missing thought. " +
      "Nothing was installed.",
    );
  }
};

export const cmdServeInstall = (opts: InstallOpts = {}): void => {
  requireDarwin(opts);
  const log = opts.log ?? ((line: string) => console.log(line));
  const env = opts.env ?? process.env;
  const uid = opts.uid ?? process.getuid?.() ?? 501;
  const launchctl = opts.launchctl ?? realLaunchctl;
  const file = plistPathFor(opts);
  const logPath = join(defaultStateDir(env), "serve.log");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, plistFor(env, logPath));
  // Bootout-first, tolerated: "not loaded" is the ordinary first install. This is also what
  // makes REINSTALL THE RESTART (spec § 7): re-running install bounces the unit and re-resolves
  // every absolute path in the plist.
  launchctl(["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]);
  const boot = launchctl(["bootstrap", `gui/${uid}`, file]);
  if (boot.status !== 0) {
    throw new Error(`serve install: launchctl bootstrap failed — ${boot.detail || `status ${boot.status}`}. The plist is written at ${file}; nothing is loaded.`);
  }
  log(`installed the login item ${LAUNCHD_LABEL} — ${file}`);
  // Spec § 6: the receipt names the port it will claim. Install is not the place to resolve an
  // unreadable serve.json (that refusal belongs to `serve` itself at boot) — so on that path this
  // line simply says nothing false, and the plain sentence below stands unchanged.
  const portRead = readServePortChecked({}, env);
  log(portRead.kind === "ok"
    ? `zettel serve now starts at login on port ${portRead.port}, restarts on crash, and re-checks itself every ${START_INTERVAL_S}s.`
    : `zettel serve now starts at login, restarts on crash, and re-checks itself every ${START_INTERVAL_S}s.`);
  log(`its output lands in ${logPath}. Re-run this command after upgrading zettel — reinstall is the restart.`);
  log("remove it with 'zettel serve uninstall'.");
};

export const cmdServeUninstall = (opts: InstallOpts = {}): void => {
  requireDarwin(opts);
  const log = opts.log ?? ((line: string) => console.log(line));
  const uid = opts.uid ?? process.getuid?.() ?? 501;
  const file = plistPathFor(opts);
  if (!existsSync(file)) {
    log(`no login item is installed: there is no ${file}, so there is nothing to remove.`);
    log("install one with 'zettel serve install'.");
    return;
  }
  // Bootout also stops the host the unit was running — said out loud, because "uninstall" that
  // silently kills a server reads as a crash from the browser's side.
  (opts.launchctl ?? realLaunchctl)(["bootout", `gui/${uid}/${LAUNCHD_LABEL}`]);
  unlinkSync(file);
  log(`removed the login item ${LAUNCHD_LABEL} and stops the host it was running.`);
  log("zettel serve no longer starts at login. A terminal 'zettel serve' (or any verb) still starts one on demand.");
};
