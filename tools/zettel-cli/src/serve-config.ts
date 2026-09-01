import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConfigDir } from "./seat.ts";

// THE PORT THE PERSON CHOSE — which is why this lives in the CONFIG home beside roots.json and
// runners.json, not in the state dir: a chosen port survives reboots and belongs in a backup,
// while the port a server actually LANDED on stays a process fact in the discovery file. Nothing
// but `zettel serve` reads this: clients keep finding the server through the note and the
// handshake, so the referee does not move (spec § 2).
//
// 9388 spells ZETT on a phone keypad, sits outside every OS's ephemeral range (macOS/BSD
// 49152–65535, Linux 32768–60999) so a transient outgoing socket can never be squatting on it at
// boot, carries no IANA assignment, and is not dev-server country (3000/5173/8000/8080/4200) or
// Chrome-blocked. Spec § 2 carries the full defense.
export const DEFAULT_SERVE_PORT = 9388;

export const serveConfigPath = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): string => join(opts?.configDir ?? defaultConfigDir(env), "serve.json");

/**
 * THE MCP DOOR'S URL ON THIS HOST, derived rather than hardcoded: a host carrying a `serve.json`
 * port would otherwise be handed an address that is wrong for it.
 *
 * It lives here, beside the port it is built from, because TWO surfaces now print it — the
 * signed-record write refusal (`doc-io.ts`) and `watch`'s writability notice
 * (`watch/writability.ts`) — and an address that drifts between the two is worse than either
 * saying nothing. Falls back to the compiled default when `serve.json` is unreadable: pointing
 * somewhere is the whole job of a sentence like this, and a config error is not the story it is
 * there to tell (`zettel serve` tells that one, loudly, at boot).
 */
export const mcpDoorUrl = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const read = readServePortChecked(opts, env);
  return `http://127.0.0.1:${read.kind === "ok" ? read.port : DEFAULT_SERVE_PORT}/.well-known/zettel/mcp`;
};

export type ServePortRead =
  | { readonly kind: "ok"; readonly port: number; readonly source: "serve.json" | "default" }
  | { readonly kind: "unreadable"; readonly reason: string };

// STRICT, and read ONCE at boot (the port is bound once — there is no live re-read to be
// tolerant for). Same posture as runners-config.ts: an unreadable config must surface at the one
// moment a person is watching a terminal, never become a silently different port.
export const readServePortChecked = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): ServePortRead => {
  const path = serveConfigPath(opts, env);
  let raw: string;
  try { raw = readFileSync(path, "utf8"); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "ok", port: DEFAULT_SERVE_PORT, source: "default" };
    }
    return { kind: "unreadable", reason: `serve.json could not be read: ${(err as Error).message} (${path})` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return { kind: "unreadable", reason: `serve.json is not valid JSON (${path})` }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "unreadable", reason: `serve.json must be a JSON object like {"port": 9388} (${path})` };
  }
  const port = (parsed as { port?: unknown }).port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    return { kind: "unreadable", reason: `serve.json needs an integer "port" between 0 and 65535 (0 means the OS picks) (${path})` };
  }
  return { kind: "ok", port, source: "serve.json" };
};
