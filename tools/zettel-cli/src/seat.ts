import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { deriveAgent } from "./args.ts";
import { isMintableSeat, normalizeSeat, seatRefusal, SEAT_GRAMMAR } from "@zettel/collaboration/src/seat-grammar.ts";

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

export type SeatSource = "flag" | "env" | "worktree" | "config" | "global" | "prompt";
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
const IDENTITY_FILE = "identity.json";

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

export const identityPath = (opts?: SeatStoreOpts): string =>
  join(opts?.configDir ?? defaultConfigDir(), IDENTITY_FILE);

/** `~/.config/zettel/seats.json` rather than the absolute path, when it is under $HOME. */
const displayPath = (p: string): string => {
  const h = homedir();
  return h && p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};

interface SeatEntry { readonly seat: string; readonly chosen: string }

export const isHumanSeat = (seat: string): boolean => !seat.includes("/");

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

export const readGlobalSeat = (opts?: SeatStoreOpts): SeatEntry | null => {
  const p = identityPath(opts);
  if (!existsSync(p)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(p, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const seat = nonBlank((parsed as Partial<SeatEntry>).seat);
    if (seat === null || !isHumanSeat(seat)) return null;
    return { seat, chosen: nonBlank((parsed as Partial<SeatEntry>).chosen) ?? "" };
  } catch {
    return null;
  }
};

export const writeGlobalSeat = (seat: string, opts?: SeatStoreOpts): void => {
  if (!isHumanSeat(seat)) throw new Error(`zettel identity: ${JSON.stringify(seat)} names an agent/session seat, not a human default`);
  const p = identityPath(opts);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ seat, chosen: today() } satisfies SeatEntry, null, 2)}\n`, { mode: 0o600 });
};

export const describeSource = (read: SeatRead, opts?: SeatStoreOpts): string => {
  switch (read.source) {
    case "flag": return "from --agent";
    case "env": return "from ZETTEL_AGENT";
    case "worktree": return "derived from the git worktree name";
    // Concrete, because "whose seat is this?" has to be answerable at last. A bare "stored"
    // leaves a person no file to open and no date to reason about.
    case "config": return `from ${displayPath(seatsPath(opts))}${read.chosen ? ` (chosen ${read.chosen})` : ""}`;
    case "global": return `from ${displayPath(identityPath(opts))}${read.chosen ? ` (chosen ${read.chosen})` : ""}`;
    case "prompt": return "chosen at init";
  }
};

/**
 * The resolution chain: --agent -> ZETTEL_AGENT -> worktree -> stored seat -> global human
 * identity (only when explicitly allowed) -> null.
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
  opts?: { env?: string | null; derived?: string | null; configDir?: string | null; allowGlobal?: boolean },
): SeatRead | null => {
  const flag = nonBlank(fromArgv);
  if (flag) return { seat: flag, source: "flag" };
  const env = nonBlank(opts?.env !== undefined ? opts.env : process.env["ZETTEL_AGENT"]);
  if (env) return { seat: env, source: "env" };
  const derived = nonBlank(opts?.derived !== undefined ? opts.derived : deriveAgent(process.cwd()));
  if (derived) return { seat: derived, source: "worktree" };
  if (dir !== null) {
    const stored = readStoredSeat(dir, opts);
    if (stored && isHumanSeat(stored.seat)) return { seat: stored.seat, source: "config", chosen: stored.chosen };
  }
  if (opts?.allowGlobal === true) {
    const global = readGlobalSeat(opts);
    if (global) return { seat: global.seat, source: "global", chosen: global.chosen };
  }
  return null;
};

/**
 * THE CONDITION on reading a stored human default, as one function every door calls.
 *
 * It used to be spelled `process.stdin.isTTY` at the write doors and hard-coded `true` at the
 * seat verb, and that drift is exactly how `zettel seat` came to answer for a process other than
 * the one asking: it reported the name a DIFFERENT run, at a terminal, would write as. Two
 * spellings of one rule is one spelling too many — the same reason `requireAgent` exists instead
 * of a per-verb allowlist.
 *
 * `isTTY` AND NOT "is a terminal": the two part company constantly. `zettel seat rec | less`,
 * `cat handles.txt | while read h; do zettel comment …; done`, and every `spawnSync` in a test
 * are all run by a person at a terminal whose stdin is a pipe. The gate refuses all three, so
 * every message about it is worded against stdin rather than against the terminal.
 */
export const globalSeatIsReadable = (): boolean => process.stdin.isTTY === true;

// PERSIST ONLY A HUMAN SEAT A HUMAN CHOSE.
//
// Keep the source list and the decision together: callers must not each grow their own idea of
// which doors count as a human choice. In particular, a name is not self-describing; its shape
// can reject an agent/session seat from a human-default store, but cannot prove who supplied an
// otherwise human-shaped name.
const GLOBAL_HUMAN_SOURCES: readonly SeatSource[] = ["prompt", "flag", "global"];

/** Pure persistence decision; `tty` is injected so CLI entry-point I/O never enters unit tests. */
export const mayPersistGlobalSeat = (read: SeatRead, tty: boolean): boolean =>
  GLOBAL_HUMAN_SOURCES.includes(read.source) &&
  isHumanSeat(read.seat) &&
  (read.source !== "flag" || tty);

/**
 * The words that condition is said in, in ONE place, because it is printed at five doors (init's
 * `seat stored` line, init's advice when nothing was stored, both branches of `seat --global`,
 * `seat <dir>`, and the write refusal) and five copies of a promise drift into four promises and
 * a lie.
 *
 * TWO CLAUSES, not one sentence, because the doors need different sentences. Some state the
 * condition as a standing fact ("this is how it is read"), some report it as failing right now
 * ("...and not here"), and one has to fit inside a thrown Error. A single pre-baked sentence made
 * every one of them read like two sentences collided — which is its own kind of untrue, in a
 * message whose entire job is to be understood on the first read. Callers own the sentence and
 * their own indentation; they do not own the words.
 */
export const GLOBAL_SEAT_CONDITION =
  "read back only when stdin is a terminal (never a pipe, a redirect, or a spawned process)";

/** What to do instead, wherever the condition does not hold. */
export const SCRIPTED_SEAT_ESCAPES =
  "a script, CI step, or test passes --agent <name> or sets ZETTEL_AGENT instead";

// ---- the grammar, at every non-interactive door ----------------------------
//
// NORMALIZATION SPLITS BY DOOR, and the split is the whole ruling in one line:
//
//   * The INTERACTIVE PROMPT normalizes and CONFIRMS (see promptForSeat). `Julian Krispel` ->
//     "write as julian-krispel? [Y/n]". A confirmed proposal IS a chosen identity: a person
//     was shown the name and said yes. That is the natural answer to "Who are you?" handled
//     gracefully instead of punished.
//   * Every OTHER door REFUSES, non-zero, printing the grammar AND the suggestion. It never
//     silently transforms, because a silently-normalized seat in a non-interactive context is
//     a name the caller did not choose — which is the entire defect this closes, wearing a
//     helpful face. `--agent` and `ZETTEL_AGENT` are scripted; the stored seat in seats.json
//     is a file a person may have hand-edited months ago; the worktree derivation is a regex's
//     opinion about a directory name. None of the three has anyone standing there to agree.

/** Which door a seat came in through, in words a person can go and look at. */
const doorOf = (read: SeatRead, opts?: SeatStoreOpts): string => {
  switch (read.source) {
    case "flag": return "--agent";
    case "env": return "ZETTEL_AGENT";
    case "worktree": return "derived from the git worktree name";
    case "config": return displayPath(seatsPath(opts));
    case "global": return displayPath(identityPath(opts));
    case "prompt": return "chosen at the prompt";
  }
};

/**
 * Throws unless this seat may be minted. Called by `requireAgent` (so every write verb
 * inherits it) and by the init path — the four non-interactive doors and the prompt's own
 * confirmed answer all pass through here on their way to a transaction.
 *
 * `writeTxn` asserts the same rule again at the point of writing. That is not redundancy for
 * its own sake: this one exists to produce a message naming the door, and that one exists so a
 * write verb added later cannot bypass the rule by forgetting to call this.
 */
export const assertMintableSeat = (read: SeatRead, opts?: SeatStoreOpts): string => {
  if (!isMintableSeat(read.seat)) throw new Error(seatRefusal(read.seat, doorOf(read, opts)));
  return read.seat;
};

// A default OFFERED to a human who can see it and overrule it -- never a silent fallback. That
// is what separates this from the suffix-stripping row 14 deleted: there, a regex chose a name
// and nobody was ever shown it.
//
// Run through `normalizeSeat` rather than a local lowercase/space-squash, so the offered
// default is by construction a name the prompt can accept: `git config user.name` is a HUMAN
// name ("Julian Krispel", "J. O'Brien", "Ana Ruiz-Pérez"), and offering one the grammar then
// rejects would make the prompt argue with its own suggestion.
export const defaultSeatName = (): string | null => {
  try {
    const name = execFileSync("git", ["config", "user.name"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const trimmed = nonBlank(name);
    if (trimmed) return normalizeSeat(trimmed);
  } catch {
    // no git, or no user.name configured -- fall through
  }
  const user = nonBlank(process.env["USER"]);
  return user === null ? null : normalizeSeat(user);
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
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("");
    console.log("Who are you? This name is attributed to everything you write, and the");
    console.log("record is append-only — it cannot be changed retroactively.");
    console.log("");
    return await negotiateSeat(
      { ask: (q) => rl.question(q), say: (line) => console.log(line) },
      defaultSeatName(),
    );
  } finally {
    rl.close();
  }
};

/** The prompt's conversation, with its I/O injected so the loop is testable without a terminal. */
export interface PromptIo {
  readonly ask: (question: string) => Promise<string>;
  readonly say: (line: string) => void;
}

/**
 * NORMALIZE AND CONFIRM — the one door where a name outside the grammar is not a refusal.
 *
 * `Julian Krispel` is not an edge case; it is the single most probable string a stranger
 * produces at "Who are you?". Refusing it here would mean the acceptance test is one you pass
 * by knowing what not to type. Instead we show the seat we would write as and ask. The person
 * SEES the name before it becomes permanent, and saying yes makes it their decision — the same
 * standard every other seat in this codebase is held to.
 *
 * A name that already satisfies the grammar is accepted with no question asked: confirming
 * something that needed no change is noise, and noise is how confirmations stop being read.
 */
export const negotiateSeat = async (io: PromptIo, fallback: string | null): Promise<string> => {
  for (;;) {
    const answer = await io.ask(`  Your name${fallback ? ` [${fallback}]` : ""}: `);
    const raw = nonBlank(answer) ?? fallback;
    if (raw === null) {
      io.say("  (a name is required)");
      continue;
    }
    if (isMintableSeat(raw)) return raw;
    const proposal = normalizeSeat(raw);
    if (proposal === null) {
      io.say(`  There is nothing in ${JSON.stringify(raw)} a seat name can be made from — ${SEAT_GRAMMAR}.`);
      continue;
    }
    io.say(`  Your name goes in every filename you write, so it has to be a plain token:`);
    io.say(`  ${SEAT_GRAMMAR}.`);
    const yes = await io.ask(`  Write as ${JSON.stringify(proposal)}? [Y/n] `);
    const t = yes.trim().toLowerCase();
    if (t === "" || t === "y" || t === "yes") return proposal;
    io.say("  All right — type the name you want instead.");
  }
};

/**
 * `zettel seat <dir> [name]` — show or change the override for one record.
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
  opts?: { env?: string | null; derived?: string | null; configDir?: string | null; allowGlobal?: boolean },
): void => {
  const allowGlobal = opts?.allowGlobal ?? globalSeatIsReadable();
  // TWO resolutions, and the difference between them is the whole point of this verb.
  //
  // `shown` is what is ON DISK — resolved ungated, because "what is stored?" is a fair question
  // and hiding the answer would trade one wrong reply for another. `acting` is what the NEXT
  // WRITE VERB will actually get, which is the question a caller is really asking when they run
  // `zettel seat`. They diverge in exactly one case (a stored global default, gate closed), and
  // that case used to be reported as the first with no mention of the second.
  const shown = resolveSeat(dir, fromArgv, { ...opts, allowGlobal: true });
  const acting = allowGlobal ? shown : resolveSeat(dir, fromArgv, { ...opts, allowGlobal: false });

  if (next === undefined) {
    if (shown === null) {
      console.log(`no seat set for ${dir}`);
      console.error(`zettel: set one with 'zettel seat ${dir} <name>' (or run 'zettel init' in a new record, which asks).`);
      return;
    }
    console.log(`${shown.seat}  (${describeSource(shown, opts)})`);
    // Only reachable when `shown` came from the global default, since every other source is
    // ungated. Saying nothing here is ADR 021's shape at the door most likely to be consulted:
    // a name promised by the verb whose entire job is "who will I write as?", refused by the
    // very next command.
    if (acting === null) {
      console.error(
        `zettel: heads up — that is your stored human default, ${GLOBAL_SEAT_CONDITION}. ` +
        `Not so here, so a write from this context refuses rather than using it — ` +
        `pass --agent <name> or set ZETTEL_AGENT.`,
      );
    }
    return;
  }

  // The record override door. `zettel seat <dir> <name>` is a command line, not a conversation, so it
  // refuses rather than normalizes — and it refuses BEFORE writing, so a rejected name never
  // becomes the record's remembered default and never has to be un-stored.
  if (!isMintableSeat(next)) throw new Error(seatRefusal(next, `zettel seat ${dir}`));

  const previous = readStoredSeat(dir, opts);
  writeStoredSeat(dir, next, opts);
  console.log(`seat for ${dir} is now ${next}${previous && previous.seat !== next ? `  (was ${previous.seat})` : ""}`);

  // A shadowing override means the seat we just stored will not be what the next command uses.
  // Saying nothing here would make the write look successful and behave like a no-op.
  //
  // ASK THE RESOLVER, rather than restating its precedence table here. The old form tested
  // `before.source !== "config"`, which is true of the GLOBAL default too — and the global ranks
  // BELOW a record seat, so storing one over a global announced that the write it had just won
  // would still be lost, and sent the reader off to unset an override that was never in the way.
  // A copy of a precedence order is a copy that can be wrong; a call cannot be.
  const after = resolveSeat(dir, fromArgv, { ...opts, allowGlobal });
  if (after === null) {
    // Reachable only for a seat resolveSeat declines to read back: a stored record seat is
    // honoured only when it names a human (no `/`), so an agent seat stored here is written to
    // disk and never consulted. Storing it silently is the same no-op-reported-as-success.
    console.error(
      `zettel: heads up — nothing will read that back. A record seat is used only when it names ` +
      `a human (no '/'), and there is no other identity here, so the next write refuses.`,
    );
  } else if (after.seat !== next) {
    console.error(
      `zettel: heads up — writes will still use ${after.seat} (${describeSource(after, opts)}), ` +
      `which takes priority over the stored seat.`,
    );
  }
};

export const cmdGlobalSeat = (
  next: string | undefined,
  opts?: { configDir?: string | null; allowGlobal?: boolean },
): void => {
  const before = readGlobalSeat(opts);

  if (next === undefined) {
    if (before === null) {
      console.log("no global seat set");
      console.error("zettel: set one with 'zettel seat --global <name>'.");
      return;
    }
    console.log(`${before.seat}  (${describeSource({ seat: before.seat, source: "global", chosen: before.chosen }, opts)})`);
    // SHOWING the default makes the same promise SETTING it does, so it carries the same
    // condition. The set branch said so and the show branch did not, which left the cheaper,
    // likelier command — the one you run when you are asking rather than deciding — as the one
    // that told you least.
    console.log(`  ${GLOBAL_SEAT_CONDITION}`);
    console.log(`  ${SCRIPTED_SEAT_ESCAPES}`);
    if (!(opts?.allowGlobal ?? globalSeatIsReadable())) {
      console.error("zettel: stdin is not a terminal here, so a write from this context refuses rather than using this default.");
    }
    return;
  }

  if (!isMintableSeat(next)) throw new Error(seatRefusal(next, "zettel seat --global"));
  writeGlobalSeat(next, opts);
  console.log(`global seat is now ${next}${before && before.seat !== next ? `  (was ${before.seat})` : ""}`);
  // Same promise as init's `seat stored` line, so it carries the same condition. See persistSeat.
  console.log(`  ${GLOBAL_SEAT_CONDITION}`);
  console.log(`  ${SCRIPTED_SEAT_ESCAPES}`);
};
