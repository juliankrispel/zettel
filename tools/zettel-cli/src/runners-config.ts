import { readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { isMintableSeat } from "@zettel/collaboration";
import { defaultConfigDir } from "./seat.ts";

export const DEFAULT_RESUME_WITHIN_MS = 30 * 60_000;

export interface RunnerEntry {
  readonly seat: string;
  readonly argv: readonly string[];
  readonly sessionIdField: string;
  readonly resumeArgv?: readonly string[];
  readonly timeoutMs: number;
  readonly resumeWithinMs: number;
  /**
   * Declared policy for the later staff reading. This label confines nothing: the executable or
   * sandbox wrapper in argv is the machine-access enforcement boundary. Internet-reaching agents
   * are barred from sealed records by default; sealing is spec-only today, so that invariant has
   * no runtime branch to enforce in this slice.
   */
  readonly machine: {
    readonly repos: readonly string[];
    readonly egress: "none" | "internet";
  };
}

export type RunnersRead =
  | { readonly kind: "ok"; readonly entries: readonly RunnerEntry[] }
  | { readonly kind: "unreadable"; readonly reason: string };

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "powershell.exe", "cmd", "cmd.exe"]);
const positiveSafeInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const parseArgv = (value: unknown, tokens: readonly string[]): readonly string[] | null => {
  if (!Array.isArray(value) || value.length === 0 || !value.every((a) => typeof a === "string" && a.length > 0 && !a.includes("\0"))) return null;
  const args = value as string[];
  if (!isAbsolute(args[0]!) || SHELLS.has(basename(args[0]!).toLowerCase())) return null;
  if (tokens.some((token) => args.filter((arg) => arg === token).length !== 1)) return null;
  if (args.some((arg) => !tokens.includes(arg) && (arg.includes("{") || arg.includes("}")))) return null;
  return args;
};

const parseEntry = (item: unknown): RunnerEntry | null => {
  if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
  const row = item as Record<string, unknown>;
  const {
    seat, argv, sessionIdField = "session_id", resumeArgv,
    timeoutMs, resumeWithinMs = DEFAULT_RESUME_WITHIN_MS, machine,
  } = row;
  if (typeof seat !== "string" || !isMintableSeat(seat)) return null;
  const args = parseArgv(argv, ["{prompt}"]);
  if (args === null) return null;
  if (args.some((a) => a === "--resume" || a.startsWith("--resume="))) return null;
  if (typeof sessionIdField !== "string" || sessionIdField.length === 0) return null;
  const resumeArgs = resumeArgv === undefined ? undefined : parseArgv(resumeArgv, ["{session}", "{prompt}"]);
  if (resumeArgs === null) return null;
  if (!positiveSafeInt(timeoutMs) || !positiveSafeInt(resumeWithinMs)) return null;
  if (machine === null || typeof machine !== "object" || Array.isArray(machine)) return null;
  const policy = machine as Record<string, unknown>;
  if (!Array.isArray(policy.repos) || !policy.repos.every((p) => typeof p === "string" && isAbsolute(p))) return null;
  if (policy.egress !== "none" && policy.egress !== "internet") return null;
  return {
    seat, argv: args, sessionIdField, ...(resumeArgs === undefined ? {} : { resumeArgv: resumeArgs }),
    timeoutMs, resumeWithinMs,
    machine: { repos: policy.repos as string[], egress: policy.egress },
  };
};

export const matchRunner = (seat: string, entries: readonly RunnerEntry[]): RunnerEntry | null =>
  entries.find((entry) => entry.seat === seat) ?? null;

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
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "ok", entries: [] };
    return { kind: "unreadable", reason: `runners.json could not be read: ${(err as Error).message} (${path})` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return { kind: "unreadable", reason: `runners.json is not valid JSON (${path})` }; }
  if (!Array.isArray(parsed)) return { kind: "unreadable", reason: `runners.json must be a JSON array (${path})` };
  const entries = parsed.map(parseEntry);
  if (entries.some((entry) => entry === null)) {
    return { kind: "unreadable", reason: `runners.json contains an invalid runner entry (${path})` };
  }
  const valid = entries as RunnerEntry[];
  if (new Set(valid.map((entry) => entry.seat)).size !== valid.length) {
    return { kind: "unreadable", reason: `runners.json contains duplicate seats (${path})` };
  }
  return { kind: "ok", entries: valid };
};
