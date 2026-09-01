import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultStateDir } from "./discovery.ts";

// WHO ANSWERS FOR A SEAT -- a seat's last known session, sitting beside server.json in state
// (never config, never a record: a session URL is transport, and transport never enters a Doc --
// see the renudge design, docs/superpowers/specs/2026-08-30-renudge-design.md §3).
//
// One row per seat, last writer wins, NEVER auto-expired: the ruling that founded this slice
// reads "holds or last held a seat", and a dead-but-resumable session is exactly what the link is
// for. `at` is testimony for the UI ("registered 2h ago"), never a decider -- which is also why
// `at` is a caller-supplied argument here, never `Date.now()` read inside this module: a workflow
// that replays registrations must be able to pass the ORIGINAL timestamp, not the replay's.
//
// THIS STORE CURRENTLY HAS NO WRITER, DELIBERATELY. `zettel watch --session <url>` was the first
// one and was CUT (see the revert): a flag can only serve sessions that run a CLI, which is the
// population the harness already addresses by name -- while the sessions this registry exists for
// (ChatGPT, Claude cowork, anything reaching a hosted MCP) run no CLI and could never write here.
// Registration belongs to the MCP door, which is the one place that learns a seat's client
// identity as a side effect of that seat actually writing. Until that lands, `zettel sessions`
// reads an empty registry and says so.
//
// This module is pure state-file plumbing: it does not validate a URL's shape, because that
// refusal belongs to whichever door eventually writes here, before this module is reached.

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
 *
 * A write reconstructs every OTHER seat's row from the closed `{seat, url, at}` shape (see
 * `parseRow`) -- any field outside that schema does not survive a neighbor's write. Deliberate:
 * the schema is closed until the spec grows it, same posture as `runners.json`'s quarantine.
 *
 * THE CONCURRENT-WRITER RACE, NAMED RATHER THAN HIDDEN. The rename makes each write atomic for
 * READERS -- nobody ever sees a half-written file -- but it does nothing for WRITERS: this is a
 * read-modify-write, and two processes registering DIFFERENT seats around the same moment can
 * each read the file before the other's rename lands, so the second rename overwrites the first
 * writer's row with a snapshot that predates it. Unlike `discovery.ts`'s single ServerRecord
 * (replace-the-whole-file, nothing to merge), this file holds one row per seat, so there is a
 * merge step for two writers to race over.
 *
 * The design accepts this rather than adding locking, because the loss self-heals by the shape of
 * the writer that will land here: the MCP door re-registers a seat on EVERY write that seat makes,
 * so a row a race dropped is rewritten the next time that session does anything at all. (The
 * original justification named `watch --session`'s re-arm heartbeat; that writer was cut, and the
 * door's per-write registration replaces it with a strictly more frequent one.) The direction of
 * the failure is the safe one either way -- a lost update means a seat's session link is briefly
 * stale or missing, never a silently dropped mention.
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
