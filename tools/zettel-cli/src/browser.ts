import { spawn } from "node:child_process";

// ONE BEST-EFFORT DOOR INTO THE SYSTEM BROWSER.
//
// Both `edit` and an explicitly-run `serve` open a URL. Keeping the platform command and the
// ZETTEL_OPENER escape hatch here means those two doors cannot quietly diverge. A missing opener
// is deliberately non-fatal: both callers put the URL on screen before this runs, and losing a
// convenience must never take down a server or turn a valid document address into an error.

const openerFor = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] => {
  // Keep the ordinary process read explicit as well as allowing a sandboxed environment in tests.
  const override = env === process.env ? process.env["ZETTEL_OPENER"] : env["ZETTEL_OPENER"];
  if (override) return override.split(" ").filter(Boolean);
  return [platform === "darwin" ? "open" : platform === "win32" ? "start" : "xdg-open"];
};

export const openInBrowser = (
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): void => {
  const [opener, ...openerArgs] = openerFor(env, platform);
  const child = spawn(opener!, [...openerArgs, url], { stdio: "ignore", detached: true, env });
  // spawn reports ENOENT asynchronously. Without this listener an absent `open`/`xdg-open`
  // crashes the caller a tick after it has already printed a perfectly usable URL.
  child.on("error", () => {});
  child.unref();
};
