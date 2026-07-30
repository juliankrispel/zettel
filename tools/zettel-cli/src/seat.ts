import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { deriveAgent } from "./args.ts";

// IDENTITY, for a human who has never seen this project.
//
// Row 14 abolished the shared `advisor/cli` seat: an unnamed AGENT session landing in a shared
// seat produces unrepairable meta.agent attribution in an append-only record. That reasoning is
// about machines, where a wrong seat is silent and permanent. It is not about a person naming
// themselves once, at a prompt, having been shown the name -- that is the decision a PERSON
// made, which is the category row 14 said belongs in a record.
//
// So the refusal survives everywhere it was load-bearing (see resolveSeat's null return and
// the non-TTY throw in promptForSeat), and yields only where a human is demonstrably present.

export type SeatSource = "flag" | "env" | "worktree" | "config" | "prompt";
export interface SeatRead {
  readonly seat: string;
  readonly source: SeatSource;
  /** ISO date the seat was chosen. Present only for `config`. */
  readonly chosen?: string;
}

// Blank-or-whitespace is ABSENT, never an identity -- the same coercion args.ts applies to
// --agent and ZETTEL_AGENT, for the same reason: an empty seat fails to round-trip through the
// txn-filename grammar and leaves the counter stuck at 0 forever.
const nonBlank = (s: unknown): string | null =>
  typeof s === "string" && s.trim() !== "" ? s.trim() : null;

// ---- where a chosen seat is stored -----------------------------------------
//
// OUTSIDE THE RECORD, in per-user config. This is the whole point, so it is worth saying why
// plainly: the seat used to live at `<record>/.seat`, and every transport carried it. git
// carried it, so we added a .gitignore; `cp -r` and `tar` carried it anyway, because .gitignore
// is a GIT mechanism and this project's collaboration model is sneakernet -- a record travels by
// any transport, which is the premise, not an edge case.
//
// Each patch closes one transport. A fence that needs a patch per transport is drawn on the
// wrong side of the thing it guards. Closing the class by VERIFICATION (a fingerprint checked on
// read) needs a mechanism present and correct in every future reader; closing it by CONSTRUCTION
// means THERE IS NOTHING TO CARRY. The house has ruled this way every time: roster and presence
// live butler-side and never touch the record; scrub position is UI state, never record content.
// Identity is per-worktree, per-session, per-writer -- never per-document. `.seat` inside the
// record directory was the anomaly, and both leaks were the anomaly presenting.
//
// This does not weaken record-dir self-containment, it purifies it. Self-containment means base
// + txns replaying to the document, files merged by union. A seat was never in the union-merge
// story and was never record content; a record directory carrying only the record is MORE
// self-contained, not less.

const SEATS_FILE = "seats.json";

/**
 * `$XDG_CONFIG_HOME/zettel` when set, else `~/.config/zettel`.
 *
 * `~/.config` on macOS too, rather than `~/Library/Application Support`. Deliberate: this is a
 * file a person may want to open, and a predictable, greppable, documentable path is worth more
 * for one small config than platform convention is.
 */
export const defaultConfigDir = (env: NodeJS.ProcessEnv = process.env): string =>
  join(nonBlank(env["XDG_CONFIG_HOME"]) ?? join(homedir(), ".config"), "zettel");

/** Injected in tests so no suite ever writes to the developer's real config. */
export interface SeatStoreOpts { readonly configDir?: string | null }

export const seatsPath = (opts?: SeatStoreOpts): string =>
  join(opts?.configDir ?? defaultConfigDir(), SEATS_FILE);

/** `~/.config/zettel/seats.json` rather than the absolute path, when it is under $HOME. */
const displayPath = (p: string): string => {
  const h = homedir();
  return h && p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};

interface SeatEntry { readonly seat: string; readonly chosen: string }

/**
 * The key is the record directory's REALPATH.
 *
 * Real, not lexical: `/tmp` is a symlink to `/private/tmp` on macOS, so a lexical key would
 * store and look up under different strings for the same directory and silently never match.
 *
 * Two consequences worth stating so nobody "fixes" them later:
 *
 * 1. A MOVED record has no entry, so the next write prompts or refuses. That is the intended
 *    path, not a regression -- the same failure direction as a cloned record. A stored seat is a
 *    claim about a place on this machine; move the place and the claim expires.
 * 2. Two worktrees that materialise the SAME record at different paths get INDEPENDENT entries.
 *    Also intended: identity is per-worktree. Collapsing them into one entry would put one
 *    session's name into another session's writes, which is the misattribution row 14 exists to
 *    prevent, arriving through a helpful-looking door.
 */
const recordKey = (dir: string): string | null => {
  try {
    return realpathSync(dir);
  } catch {
    return null; // does not exist / unreadable -- absent, never an error
  }
};

const readStore = (opts?: SeatStoreOpts): Record<string, unknown> => {
  const p = seatsPath(opts);
  if (!existsSync(p)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(p, "utf8"));
    // A corrupt or hand-mangled config degrades to "no seats stored", exactly as an unreadable
    // .seat used to: identity falls through the chain to a prompt or a refusal. It must never
    // throw, or one bad byte in one config file would break every verb in every record.
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

export const readStoredSeat = (dir: string, opts?: SeatStoreOpts): SeatEntry | null => {
  const key = recordKey(dir);
  if (key === null) return null;
  const entry = readStore(opts)[key];
  if (entry === null || typeof entry !== "object") return null;
  const seat = nonBlank((entry as Partial<SeatEntry>).seat);
  if (seat === null) return null;
  return { seat, chosen: nonBlank((entry as Partial<SeatEntry>).chosen) ?? "" };
};

// A wall-clock date, and allowed to be one: this is machine-local config, not Doc content. The
// never-put-wall-clock-time-in-a-record rule is about what goes INTO a document.
const today = (): string => new Date().toISOString().slice(0, 10);

export const writeStoredSeat = (dir: string, seat: string, opts?: SeatStoreOpts): void => {
  const key = recordKey(dir);
  if (key === null) throw new Error(`zettel: cannot store a seat for ${dir} — no such directory`);
  const store = readStore(opts);
  store[key] = { seat, chosen: today() } satisfies SeatEntry;
  const p = seatsPath(opts);
  mkdirSync(dirname(p), { recursive: true });
  // 0600: this file names a person, and it is the only thing on the machine that says which
  // records they write to.
  writeFileSync(p, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
};

export const describeSource = (read: SeatRead, opts?: SeatStoreOpts): string => {
  switch (read.source) {
    case "flag": return "from --agent";
    case "env": return "from ZETTEL_AGENT";
    case "worktree": return "derived from the git worktree name";
    // Concrete, because "whose seat is this?" has to be answerable at last. A bare "stored"
    // leaves a person no file to open and no date to reason about.
    case "config": return `from ${displayPath(seatsPath(opts))}${read.chosen ? ` (chosen ${read.chosen})` : ""}`;
    case "prompt": return "chosen at init";
  }
};

/**
 * The resolution chain: --agent -> ZETTEL_AGENT -> worktree -> stored seat -> null.
 *
 * `deriveAgent` sits ABOVE the stored seat deliberately, and its position is UNCHANGED by the
 * move out of the record directory. A worktree identity is a SESSION's claim about itself; a
 * stored seat is a directory's remembered default. A session that knows its own name must not
 * inherit the directory's.
 *
 * `<dir>/.seat` IS NOT CONSULTED, AND MUST NEVER BE AGAIN. Files by that name still exist in
 * records created before this change, and in every directory ever copied from one. Reading them
 * would restore exactly the leak this move exists to close -- a stale seat arriving by `cp -r`
 * and resurrecting itself. There is deliberately no compatibility fallback: a record with a dead
 * .seat and no config entry prompts or refuses, like any other unknown record.
 *
 * `env`/`derived`/`configDir` are injected rather than read here so the order is testable
 * without mutating process.env, chdir-ing into a fixture worktree, or touching the real config.
 */
export const resolveSeat = (
  dir: string | null,
  fromArgv: string | null,
  opts?: { env?: string | null; derived?: string | null; configDir?: string | null },
): SeatRead | null => {
  const flag = nonBlank(fromArgv);
  if (flag) return { seat: flag, source: "flag" };
  const env = nonBlank(opts?.env !== undefined ? opts.env : process.env["ZETTEL_AGENT"]);
  if (env) return { seat: env, source: "env" };
  const derived = nonBlank(opts?.derived !== undefined ? opts.derived : deriveAgent(process.cwd()));
  if (derived) return { seat: derived, source: "worktree" };
  if (dir !== null) {
    const stored = readStoredSeat(dir, opts);
    if (stored) return { seat: stored.seat, source: "config", chosen: stored.chosen };
  }
  return null;
};

// A default OFFERED to a human who can see it and overrule it -- never a silent fallback. That
// is what separates this from the suffix-stripping row 14 deleted: there, a regex chose a name
// and nobody was ever shown it.
export const defaultSeatName = (): string | null => {
  try {
    const name = execFileSync("git", ["config", "user.name"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const trimmed = nonBlank(name);
    if (trimmed) return trimmed.replace(/\s+/g, "-").toLowerCase();
  } catch {
    // no git, or no user.name configured -- fall through
  }
  return nonBlank(process.env["USER"]) ?? null;
};

/**
 * Ask, once, at init. TTY ONLY: CI, an agent spawn, and any piped invocation all throw here
 * instead, so no automated path can acquire a seat by accident, and none can HANG on a prompt
 * nobody is there to answer (which would turn every future CI run into a timeout with no
 * message).
 */
export const promptForSeat = async (dir: string): Promise<string> => {
  if (!process.stdin.isTTY) {
    throw new Error(
      "no agent identity for a write, and stdin is not a terminal so I cannot ask. " +
      "Pass --agent <name> or set ZETTEL_AGENT.",
    );
  }
  const fallback = defaultSeatName();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("");
    console.log("Who are you? This name is attributed to everything you write, and the");
    console.log("record is append-only — it cannot be changed retroactively.");
    console.log("");
    for (;;) {
      const answer = await rl.question(`  Your name${fallback ? ` [${fallback}]` : ""}: `);
      const chosen = nonBlank(answer) ?? fallback;
      if (chosen) return chosen;
      console.log("  (a name is required)");
    }
  } finally {
    rl.close();
  }
};

/**
 * `zettel seat <dir> [name]` — show or change the name you write as.
 *
 * Printing the SOURCE alongside the name is the point, not decoration: a bare name leaves
 * "why am I writing as THAT?" unanswerable without reading the spec, and in an append-only
 * record noticing a wrong seat late is noticing too late.
 *
 * `opts` is injected for the same reason it is in resolveSeat: so the sources are testable
 * without mutating process.env, chdir-ing into a fixture worktree, or writing to the real config.
 */
export const cmdSeat = (
  dir: string,
  next: string | undefined,
  fromArgv: string | null,
  opts?: { env?: string | null; derived?: string | null; configDir?: string | null },
): void => {
  const before = resolveSeat(dir, fromArgv, opts);

  if (next === undefined) {
    if (before === null) {
      console.log(`no seat set for ${dir}`);
      console.error(`zettel: set one with 'zettel seat ${dir} <name>' (or run 'zettel init' in a new record, which asks).`);
      return;
    }
    console.log(`${before.seat}  (${describeSource(before, opts)})`);
    return;
  }

  const previous = readStoredSeat(dir, opts);
  writeStoredSeat(dir, next, opts);
  console.log(`seat for ${dir} is now ${next}${previous && previous.seat !== next ? `  (was ${previous.seat})` : ""}`);

  // A shadowing override means the seat we just stored will not be what the next command uses.
  // Saying nothing here would make the write look successful and behave like a no-op.
  if (before !== null && before.source !== "config" && before.seat !== next) {
    console.error(
      `zettel: heads up — writes will still use ${before.seat} (${describeSource(before, opts)}), ` +
      `which takes priority over the stored seat.`,
    );
  }
};
