import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultStateDir } from "./discovery.ts";

// WHO ANSWERS FOR A SEAT -- a seat's last known session, sitting beside server.json in state
// (never config, never a record: a session URL is transport, and transport never enters a Doc --
// see the renudge design, docs/superpowers/specs/2026-08-30-renudge-design.md §2).
//
// One row per seat, last writer wins, NEVER auto-expired: the ruling that founded this slice
// reads "holds or last held a seat", and a dead-but-resumable session is exactly what the link is
// for. `at` is testimony for the UI ("registered 2h ago"), never a decider -- which is also why
// `at` is a caller-supplied argument here, never `Date.now()` read inside this module: a workflow
// that replays registrations must be able to pass the ORIGINAL timestamp, not the replay's.
//
// `zettel watch --session <url>` is the only writer (claim time, and every re-arm -- the natural
// heartbeat, without building one). This module is pure state-file plumbing underneath that verb;
// it does not itself validate a URL's shape -- that refusal belongs to the caller, before this
// module is ever reached (§5's "refuse before connecting").

const SESSIONS_FILE = "sessions.json";

export interface SessionRow {
  readonly seat: string;
  readonly url: string;
  readonly at: number;
}

export const sessionsPath = (env: NodeJS.ProcessEnv = process.env): string =>
  join(defaultStateDir(env), SESSIONS_FILE);

const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A single row, or null if it does not carry every required field of the right type. */
const parseRow = (item: unknown): SessionRow | null => {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
  const r = item as Record<string, unknown>;
  if (!isNonEmptyString(r["seat"])) return null;
  if (!isNonEmptyString(r["url"])) return null;
  if (!isFiniteNumber(r["at"])) return null;
  return { seat: r["seat"], url: r["url"], at: r["at"] };
};

/**
 * The rows, or `[]` -- never a throw.
 *
 * Absent file, unreadable JSON, and a non-array top level all degrade to `[]` (with a warning for
 * the latter two; absence is ordinary and gets none). Within an array, each row is checked on its
 * own -- one malformed row is skipped with a warning, and every other valid row still reads. A
 * registry nobody can inspect is a registry nobody trusts, but a registry that goes dark because
 * of one bad row is worse than one that limps.
 */
export const readSessions = (
  env: NodeJS.ProcessEnv = process.env,
  warn?: (line: string) => void,
): readonly SessionRow[] => {
  const path = sessionsPath(env);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warn?.(`sessions.json is not valid JSON, ignoring (${path})`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    warn?.(`sessions.json must be a JSON array, ignoring (${path})`);
    return [];
  }
  const rows: SessionRow[] = [];
  for (const item of parsed) {
    const row = parseRow(item);
    if (row === null) {
      warn?.(`sessions.json: skipping a malformed row (${path})`);
      continue;
    }
    rows.push(row);
  }
  return rows;
};

const serialize = (rows: readonly SessionRow[]): string => `${JSON.stringify(rows, null, 2)}\n`;

/**
 * Read-modify-write, last-writer per seat.
 *
 * Written to a sibling and renamed, same idiom as `replaceServer` in discovery.ts, so a concurrent
 * reader sees the old file or the new one and never half of either. `at` is always the caller's
 * value -- this module mints no timestamp of its own.
 */
export const registerSession = (
  seat: string,
  url: string,
  at: number,
  env: NodeJS.ProcessEnv = process.env,
): void => {
  const path = sessionsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const existing = readSessions(env); // best-effort re-read; malformed rows are simply dropped
  const others = existing.filter((r) => r.seat !== seat);
  const rows = [...others, { seat, url, at }];
  const scratch = `${path}.${process.pid}.tmp`;
  try { unlinkSync(scratch); } catch { /* absent is fine */ }
  writeFileSync(scratch, serialize(rows));
  renameSync(scratch, path);
};

/** The seat's row, or null if it has never registered a session. */
export const sessionFor = (seat: string, env: NodeJS.ProcessEnv = process.env): SessionRow | null => {
  const rows = readSessions(env);
  return rows.find((r) => r.seat === seat) ?? null;
};
