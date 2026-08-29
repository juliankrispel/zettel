import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConfigDir } from "./seat.ts";

export interface RunnerEntry { readonly prefix: string; readonly url: string; }
export type RunnersRead =
  | { readonly kind: "ok"; readonly entries: readonly RunnerEntry[] }
  | { readonly kind: "unreadable"; readonly reason: string };

// Normalize a prefix or seat to its `/`-delimited segments, dropping a trailing
// empty segment so "cc/" and "cc" are the same namespace.
const segments = (s: string): string[] => {
  const parts = s.split("/");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
};

// Whole-segment prefix: every segment of `pre` equals the same-index segment of `seat`.
const isSegmentPrefix = (pre: string, seat: string): boolean => {
  const p = segments(pre), s = segments(seat);
  if (p.length === 0 || p.length > s.length) return false;
  return p.every((seg, i) => seg === s[i]);
};

export const matchRunner = (
  seat: string,
  entries: readonly RunnerEntry[],
): RunnerEntry | null => {
  let best: RunnerEntry | null = null;
  let bestLen = -1;
  for (const e of entries) {
    if (!isSegmentPrefix(e.prefix, seat)) continue;
    const len = segments(e.prefix).length;
    if (len > bestLen) { best = e; bestLen = len; }   // longest matching prefix wins
  }
  return best;
};

export const runnersPath = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): string => join(opts?.configDir ?? defaultConfigDir(env), "runners.json");

export const readRunnersChecked = (
  opts?: { configDir?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): RunnersRead => {
  const path = runnersPath(opts, env);
  let raw: string;
  try { raw = readFileSync(path, "utf8"); }
  catch (err) {
    // Absent file = no runners, a valid state. Anything else (permission-denied, EISDIR, ...)
    // fails loudly per spec §3 rather than silently booting with zero runners.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "ok", entries: [] };
    return { kind: "unreadable", reason: `runners.json could not be read: ${(err as Error).message} (${path})` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return { kind: "unreadable", reason: `runners.json is not valid JSON (${path})` }; }
  if (!Array.isArray(parsed)) {
    return { kind: "unreadable", reason: `runners.json must be a JSON array (${path})` };
  }
  const entries: RunnerEntry[] = [];
  for (const item of parsed) {
    const prefix = (item as { prefix?: unknown } | null)?.prefix;
    const url = (item as { url?: unknown } | null)?.url;
    if (typeof prefix !== "string" || prefix.length === 0 ||
        typeof url !== "string" || !/^https?:\/\//.test(url)) {
      return { kind: "unreadable", reason: `runners.json entry needs {prefix, http(s) url} (${path})` };
    }
    entries.push({ prefix, url });
  }
  return { kind: "ok", entries };
};
