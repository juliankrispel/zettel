import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// WHERE THE SERVER IS -- a hint left by a running process, never a truth.
//
// One server per person serves every `*.zettel` under the configured roots. Since 2026-08-30 it
// claims a CONFIGURED port (serve-config.ts, default 9388) rather than port 0 -- and this file
// changes not at all: the note, not the number, is still the referee. The server writes down
// where it actually landed, every CLI invocation reads that note, and nothing anywhere assumes
// the configured value.
//
// The note is a HINT. Absence, a refused connection and a protocol mismatch are all the same
// answer -- "no server" -- and the caller's response to all three is identical: start one. Only a
// completed handshake makes the hint true, which is why nothing here probes, pings, or signals.
//
// WHY THE STATE DIR, NOT THE CONFIG DIR. `roots.json` and `seats.json` are what the PERSON CHOSE;
// they survive reboots and belong in a backup. A port and a pid are what a PROCESS IS DOING, and
// they are garbage the moment it exits. XDG separates these for exactly this reason, and mixing
// them would put a file a person is invited to edit next to one they must never touch.
//
// WHY NOT IN THE RECORD, AND NOT UNDER A ROOT. A discovery file inside a watched root would be
// scanned by the very shelf the server exists to serve, and a discovery file inside a record would
// travel with it -- by git, by `cp -r`, by tar -- and tell some other machine to connect to a port
// on a computer it has never met. Same reasoning that moved the seat out of `.seat` (`seat.ts`).
//
// WHY 0600. `?as=<seat>` and `POST /seat/release` are unauthenticated self-claims: the loopback
// bind IS the access control. This file is the address that makes the loopback port findable, so
// it is readable by its owner and nobody else -- and the mode is given to `open` at CREATE time,
// never chmod'd afterwards, because a window in which it is world-readable is a window.

const SERVER_FILE = "server.json";

/**
 * `$XDG_STATE_HOME/zettel` when set, else `~/.local/state/zettel`.
 *
 * The same idiom as `defaultConfigDir` in `seat.ts`, one shelf over. It lives HERE rather than
 * beside `defaultConfigDir` because `seat.ts` is about who is writing and this is about what is
 * running. Discovery and lifecycle invocation counts are both machine-local process facts, so
 * they share this directory; neither belongs in a document's append-only transaction history.
 */
export const defaultStateDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const xdg = env["XDG_STATE_HOME"];
  const base = typeof xdg === "string" && xdg.trim() !== "" ? xdg.trim() : join(homedir(), ".local", "state");
  return join(base, "zettel");
};

export interface ServerRecord {
  /** Wire protocol the server speaks. A mismatch reads as "no server", same as absence. */
  readonly protocol: number;
  readonly port: number;
  readonly pid: number;
  /** Names THIS process's memory -- a fresh value per start, never derived from the pid. */
  readonly epoch: string;
  /**
   * The roots this server was STARTED with. **Compatibility field — do not read it for a decision.**
   *
   * It was once "so a caller can tell whether it serves the document at hand", and that is no
   * longer true: roots are live, so this is a snapshot that goes stale the moment somebody runs
   * `zettel roots add`. THE LIVE ANSWER IS THE HANDSHAKE (`/.well-known/zettel`), which is what
   * `serve-control.ts` already insists on -- "every fact from the handshake, none from the note".
   *
   * It is still WRITTEN because deleting the write is the breaking act: an already-installed
   * older `zettel` requires this field, and a record without it reads to that build as "no
   * server" -- it spawns one, `claimServer` says taken, `readServer` says null, and
   * `replaceServer` overwrites a live server's note. Two servers on one shelf. The reader below
   * no longer requires it; the write goes a version later, once such readers are gone.
   */
  readonly roots: readonly string[];
  readonly startedAt: string;
}

/** Injected in tests so no suite ever writes to the developer's real ~/.local/state/zettel. */
export interface DiscoveryOpts { readonly stateDir?: string | null }

export const discoveryPath = (opts?: DiscoveryOpts): string =>
  join(opts?.stateDir ?? defaultStateDir(), SERVER_FILE);

const isString = (v: unknown): v is string => typeof v === "string";
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/**
 * A hint, or null.
 *
 * Absent, unreadable, corrupt, or carrying a missing or mistyped field all read as null -- with
 * one deliberate exception, `roots` (see its field comment), which degrades to `[]` instead of
 * poisoning the whole record. Two separate reasons, both load-bearing:
 *
 * - A corrupt file degrades the way `readRoots` degrades on a corrupt `roots.json`: one bad byte
 *   must not make every verb refuse. "No server" is visible and self-healing -- the next
 *   invocation starts one and rewrites the file. A throw on startup is neither.
 * - A HALF-RECORD IS NOT A HINT, IT IS A LIE. A record with a port and no protocol would send a
 *   caller to shake hands in a language it never agreed on. Partial trust is worse than none,
 *   because none is handled and partial is not.
 */
export const readServer = (opts?: DiscoveryOpts): ServerRecord | null => {
  const file = discoveryPath(opts);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const r = parsed as Record<string, unknown>;
  if (!isInt(r["protocol"]) || !isInt(r["port"]) || !isInt(r["pid"])) return null;
  if (!isString(r["epoch"]) || !isString(r["startedAt"])) return null;
  // NOT REQUIRED -- see the field's comment. Absent or malformed reads as "the writer did not say",
  // which is a true statement about a compatibility field and not grounds to discard a perfectly
  // good address. Every OTHER field stays required: a half-record is still a lie, and relaxing one
  // deliberately-deprecated field is not relaxing the rule.
  const roots = r["roots"];
  const known = Array.isArray(roots) && roots.every(isString) ? [...roots] : [];
  return {
    protocol: r["protocol"], port: r["port"], pid: r["pid"],
    epoch: r["epoch"], startedAt: r["startedAt"], roots: known,
  };
};

const serialize = (rec: ServerRecord): string => `${JSON.stringify(rec, null, 2)}\n`;

/** Create-or-fail, with the private mode applied by `open` itself rather than a later chmod. */
const writeNew = (file: string, rec: ServerRecord): void => {
  const fd = openSync(file, "wx", 0o600);
  try { writeSync(fd, serialize(rec)); } finally { closeSync(fd); }
};

/**
 * Claim the name of "the server on this machine", atomically.
 *
 * `O_EXCL` is the whole mechanism: exactly one of any number of simultaneous starts creates the
 * file, and every other one is told so. LOSING THE RACE IS NOT AN ERROR AND IT IS NOT A REASON TO
 * SPAWN -- the loser gets the standing record back and connects to it. `existing` is null when the
 * file that beat us is corrupt: someone holds the name, we simply cannot read their address, so
 * the caller must still not spawn on the strength of it.
 */
export const claimServer = (
  rec: ServerRecord,
  opts?: DiscoveryOpts,
): { kind: "claimed" } | { kind: "taken"; existing: ServerRecord | null } => {
  const file = discoveryPath(opts);
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeNew(file, rec);
    return { kind: "claimed" };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return { kind: "taken", existing: readServer(opts) };
  }
};

/**
 * Overwrite whatever is there, and never signal whatever wrote it.
 *
 * This is what "a failed handshake rewrites the file" calls: the hint pointed somewhere that did
 * not answer, or answered in a protocol we do not speak, so the note is stale and the new server
 * takes the name. It does NOT kill the pid it found -- a process signals only what it spawned, the
 * same rule the test harness obeys. The pid in a stale record may be long recycled into somebody's
 * editor; the file is ours to correct, that process is not ours to touch.
 *
 * Written to a sibling and renamed, so a concurrent reader sees the old note or the new one and
 * never half of either -- and so the 0600 mode is set by `open` on a NEW inode, which a plain
 * overwrite of an existing file would leave at whatever mode that file already had.
 */
export const replaceServer = (rec: ServerRecord, opts?: DiscoveryOpts): void => {
  const file = discoveryPath(opts);
  mkdirSync(dirname(file), { recursive: true });
  const scratch = `${file}.${process.pid}.tmp`;
  if (existsSync(scratch)) unlinkSync(scratch);
  writeNew(scratch, rec);
  renameSync(scratch, file);
};

/**
 * Remove the file only if it is still OURS -- pid AND epoch must both match.
 *
 * Not pid alone, deliberately: PIDS ARE REUSED. A server exits, the number is handed to something
 * else, and a shutdown path that matched on pid alone would cheerfully delete a SUCCESSOR's claim
 * -- leaving a live server that nobody can find and a clean-looking state dir that invites a
 * second one. The epoch names this process's memory rather than its slot in a table, so it
 * distinguishes "me" from "whoever holds my old number".
 *
 * Returns whether we removed it. False is ordinary: it means the name moved on without us.
 */
export const releaseServer = (rec: ServerRecord, opts?: DiscoveryOpts): boolean => {
  const standing = readServer(opts);
  if (standing === null) return false;
  if (standing.pid !== rec.pid || standing.epoch !== rec.epoch) return false;
  try {
    unlinkSync(discoveryPath(opts));
  } catch {
    return false;
  }
  return true;
};

/** Loopback, always: the bind address is the access control, so the origin may not vary. */
export const originOfRecord = (rec: ServerRecord): string => `http://127.0.0.1:${rec.port}`;
