import { validRunnerCommand, type RunnerCommand } from "../../butler/src/runner-command.ts";
// HIRING A STAFF — composing the runner entry, and nothing else.
//
// Row 115's rule is that the runner's ARGV is the enforcement boundary: it is the command line
// that will execute on this person's Mac, with their files in scope, every time a document
// summons that seat. Everything in this file exists so that command line is composed in ONE
// place, from a template that is known to run, rather than typed into a JSON file by hand or
// assembled by a browser.
//
// The person may choose one terminal command name. The host still composes every argument,
// including the prompt as data; callers cannot supply shell expressions or arbitrary argv.
//
// It refuses a runner it cannot compose a WORKING command line for, by name, rather than
//    writing a plausible one. See RUNNERS below: Codex is real on this machine and is hosted
//    through `zettel attend` (codex-app-server.ts), which is a different shape from a runners.json
//    argv entry — it has no `{prompt}` slot to fill. Writing a guessed Codex argv would produce a
//    staff that is configured, listed, mentionable, and silently incapable of answering, which is
//    the exact failure class row 141 was filed for.
//
// THE TEMPLATE IS COPIED FROM A RUNNER THAT WORKS, not invented here. `archivist/claude` has been
// answering on this host since 0.121.0; `claudeArgv` below reproduces its command line with the
// host-specific paths substituted. When that entry and this template disagree, the entry is right
// and this file is the bug.

import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { normalizeSeat } from "@zettel/collaboration";
import { DEFAULT_RESUME_WITHIN_MS, type RunnerEntry } from "./runners-config.ts";

/** The runners this host knows by name. */
export type RunnerKind = "claude" | "codex";

/** The default turn budget for a hired staff: five minutes on a cold start. */
export const DEFAULT_TIMEOUT_MS = 300_000;

/** The MCP config a runner is pointed at, beside `runners.json` in the config directory. */
export const MCP_CONFIG_NAME = "agent-mcp.json";

/**
 * The tools a hired staff may use, verbatim, in the order the live entry carries them.
 *
 * This list IS the access statement the sheet prints. Row 130 asks for exactly that — the
 * permitted tools shown beside the declared egress label, "so a reader sees the claim and the
 * mechanism together and a disagreement is visible rather than hidden" — so it is exported
 * rather than inlined into the argv builder.
 *
 * `Read`, `Grep` and `Glob` are the runner's own file tools, scoped by `--add-dir` to the held
 * root. Everything else is the butler's MCP door. There is no Write, no Edit, no Bash: a staff
 * changes records THROUGH the door, where the append-only covenant and the grant set apply.
 */
export const ALLOWED_TOOLS: readonly string[] = [
  "mcp__zettel__zettel_read",
  "mcp__zettel__zettel_find",
  "mcp__zettel__zettel_reply",
  "mcp__zettel__zettel_post",
  "mcp__zettel__zettel_append",
  "mcp__zettel__zettel_revise",
  "mcp__zettel__zettel_resolve",
  "mcp__zettel__zettel_react",
  "mcp__zettel__zettel_rule",
  "mcp__zettel__zettel_suggest",
  "mcp__zettel__zettel_list_records",
  "Read",
  "Grep",
  "Glob",
];

/** What this door can do with a runner it found on the machine. */
export interface RunnerFacts {
  readonly kind: RunnerKind;
  /** What a person calls it. */
  readonly label: string;
  /** Executable names to look for on PATH, in preference order. */
  readonly binaries: readonly string[];
  /** May `staff hire` write a runner entry for this one? */
  readonly hireable: boolean;
  /** When `hireable` is false, the sentence a surface prints instead of an entry. */
  readonly instead?: string;
}

export const RUNNERS: readonly RunnerFacts[] = [
  { kind: "claude", label: "Claude Code", binaries: ["claude"], hireable: true },
  {
    kind: "codex",
    label: "Codex",
    binaries: ["codex"],
    hireable: false,
    // Not a gap to fill later by pasting an argv: Codex is hosted as a long-running app-server
    // session (`codex app-server --stdio`, codex-app-server.ts) driven by `zettel attend`, which
    // has no single command line carrying a `{prompt}` token. Hiring one means starting an attend
    // host, which is a different door with a different lifecycle.
    instead: "Codex runs as a hosted session (zettel attend), not as a runner entry — hiring one "
      + "through this door is not built.",
  },
];

export const runnerFacts = (kind: RunnerKind): RunnerFacts =>
  RUNNERS.find((runner) => runner.kind === kind)!;

/**
 * The seat a display name and a runner produce — `<name>/<runner>`, exactly row 115's rule.
 *
 * Normalized through the ONE seat grammar (`normalizeSeat`), never a local slugger: the seat is
 * what every transaction this staff ever writes is attributed to, and two spellings of the same
 * name is how a record ends up with two author sets.
 *
 * THE NAME IS NORMALIZED ALONE, AND THE RUNNER IS APPENDED AFTER — not `normalizeSeat(name + "/" +
 * kind)`, which was the first shape here and was wrong in two ways its test caught:
 *
 *   * A name with nothing mintable in it ("  ") normalized to the bare seat `claude`. That is not
 *     `<name>/<runner>` at all, it names the runner rather than the person, and a bare seat sorts
 *     ABOVE every namespaced one — which under this repo's liveness ordering (AGENTS.md) changes
 *     who can repair whose text. A staff nobody named must not outrank the staff people did.
 *   * A name already carrying a slash ("a/b") produced `a/b-claude`: `normalizeSeat` collapses
 *     three segments into two, so the runner suffix silently merged into the name instead of
 *     staying the last segment. The seat must END in the runner, because that is what makes it
 *     readable as "this person, run by that tool".
 *
 * Returns null when no mintable name survives, so the caller refuses instead of inventing one.
 */
export const seatFor = (name: string, kind: RunnerKind): string | null => {
  // Any slash in the typed name is a separator the person did not get to choose; flatten it to a
  // hyphen so the whole name stays in ONE segment and the runner keeps the second.
  const slug = normalizeSeat(name.replace(/\//g, "-"));
  if (slug === null || slug.includes("/")) return null;
  return normalizeSeat(`${slug}/${kind}`);
};

/**
 * The MCP config a runner reads to find this host's write door.
 *
 * Takes the door URL WHOLE rather than an origin to append a path to: `mcpDoorUrl()`
 * (serve-config.ts) already derives it from the configured port, and a second place that knows
 * how a door URL is spelled is a second place that can disagree with the running server.
 */
export const mcpConfigFor = (doorUrl: string): string =>
  JSON.stringify({ mcpServers: { zettel: { type: "http", url: doorUrl } } }, null, 2) + "\n";

/**
 * The Claude Code command line, in the order the flags must appear.
 *
 * THE ORDER IS LOAD-BEARING, and one position in it is a trap that has already cost a session.
 * `--allowedTools` is VARIADIC: it swallows every following bare argument until the next flag.
 * If `{prompt}` were placed directly after the tool list it would be eaten as a fourteenth tool
 * name, the runner would start with no prompt, and the failure would look like a model that
 * declined to answer. `--output-format stream-json --verbose` sit between the list and the
 * prompt for that reason and no other; they are not decoration and must not be reordered away.
 */
const claudeArgv = (
  binary: string,
  heldRoot: string,
  configDir: string,
  tail: readonly string[],
): readonly string[] => [
  binary,
  "-p",
  "--model", "sonnet",
  `--add-dir=${heldRoot}`,
  "--mcp-config", join(configDir, MCP_CONFIG_NAME),
  "--strict-mcp-config",
  "--allowedTools", ...ALLOWED_TOOLS,
  "--output-format", "stream-json",
  "--verbose",
  ...tail,
];

// ---- accounts: which Claude the staff signs in as ----------------------------------------------
//
// A person can run more than one Claude account on one Mac, one config directory each, selected
// with `CLAUDE_CONFIG_DIR` (Julian's `claude-work` for his other organisation is exactly this). A
// hired staff used to inherit the host's environment and so always answered from the default
// account. The account is a fact ABOUT the entry, carried as one variable in its `env` block; the
// argv is untouched, because "the sheet never edits argv" is row 115's sentence and an account is
// not a command line.

/** One Claude account on this machine: a config directory and what to call it. */
export interface Account {
  /** "default" for the one `claude` runs as with nothing set; otherwise the `~/.claude-<label>` suffix. */
  readonly label: string;
  readonly dir: string;
  /** The account a bare `claude` would use here — a hire into it writes no env block at all. */
  readonly default: boolean;
}

/**
 * THE MARKER IS `.claude.json`, Claude Code's own state file, which every config directory that has
 * ever run gains on first launch and which no person creates by hand. `settings.json` was the
 * other candidate and was rejected: it is a file people write, so a directory holding one is a
 * directory someone prepared, not one Claude has signed in from. Never read; only its presence.
 */
const ACCOUNT_MARKER = ".claude.json";

const isAccountDir = (dir: string): boolean => {
  try { return statSync(dir).isDirectory() && existsSync(join(dir, ACCOUNT_MARKER)); }
  catch { return false; }
};

/**
 * Every Claude account on this machine, the default first.
 *
 * The default is what a bare `claude` uses: `$CLAUDE_CONFIG_DIR` when set (absolute), else
 * `~/.claude`. It is listed whether or not it exists yet, so a fresh Mac still has one thing to
 * pick. Then every `~/.claude-<label>` sibling that is a real account directory (marker above),
 * labelled by its suffix — and `~/.claude` itself, labelled "claude", when the default has been
 * pointed elsewhere. Pure over `home` and `env` so the negative cases are testable on a machine
 * that has accounts.
 */
export const discoverAccounts = (
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): readonly Account[] => {
  const configured = env["CLAUDE_CONFIG_DIR"];
  const defaultDir = configured !== undefined && configured !== "" && isAbsolute(configured) ? configured : join(home, ".claude");
  const accounts: Account[] = [{ label: "default", dir: defaultDir, default: true }];
  let names: string[] = [];
  try { names = readdirSync(home); } catch { return accounts; }
  for (const name of names.sort()) {
    const dir = join(home, name);
    if (dir === defaultDir || !isAccountDir(dir)) continue;
    if (name === ".claude") accounts.push({ label: "claude", dir, default: false });
    else if (name.startsWith(".claude-") && name.length > ".claude-".length) {
      accounts.push({ label: name.slice(".claude-".length), dir, default: false });
    }
  }
  return accounts;
};

/** The account a person named — by label, or by its absolute directory — or the default when they named none. */
export const accountNamed = (named: string | undefined, accounts: readonly Account[]): Account | null => {
  if (named === undefined || named === "") return accounts.find((a) => a.default) ?? null;
  return accounts.find((a) => a.label === named || a.dir === named) ?? null;
};

export interface HireComposeInput {
  readonly command?: RunnerCommand;
  /** The seat, already derived and normalized. */
  readonly seat: string;
  /** Absolute path to the runner executable, as `which` found it. */
  readonly binary: string;
  /** `$XDG_DATA_HOME/zettel/held` — what the staff may read, and its only declared repository. */
  readonly heldRoot: string;
  /** Where `runners.json` and the MCP config live. */
  readonly configDir: string;
  readonly timeoutMs?: number;
  readonly resumeWithinMs?: number;
  /** Which Claude account the staff answers from. Absent or default: no env block is written. */
  readonly account?: Account;
}

export type ComposeResult =
  | { readonly kind: "ok"; readonly entry: RunnerEntry }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The runner entry for a newly hired staff.
 *
 * Refuses rather than returning something `readRunnersChecked` will later reject: a relative
 * binary path cannot be an argv[0], and every caller of this function is about to write the
 * result to disk where the only reader is that checker. An entry that parses is the whole
 * contract, and the gate for this file asserts it by ROUND TRIP rather than by field.
 */
export const composeEntry = (input: HireComposeInput): ComposeResult => {
  if (input.command !== undefined && (!validRunnerCommand(input.command) || input.binary !== input.command.name)) {
    return { kind: "refused", reason: "Use a single command name with a zsh or bash login shell." };
  }
  if (input.command === undefined && !isAbsolute(input.binary)) {
    return { kind: "refused", reason: `the runner path must be absolute, not ${JSON.stringify(input.binary)}` };
  }
  if (!isAbsolute(input.heldRoot)) {
    return { kind: "refused", reason: `the held root must be absolute, not ${JSON.stringify(input.heldRoot)}` };
  }
  const account = input.account !== undefined && !input.account.default ? input.account : undefined;
  if (account !== undefined && !isAbsolute(account.dir)) {
    return { kind: "refused", reason: `the account directory must be absolute, not ${JSON.stringify(account.dir)}` };
  }
  return {
    kind: "ok",
    entry: {
      seat: input.seat,
      ...(input.command === undefined ? {} : { command: input.command }),
      argv: claudeArgv(input.binary, input.heldRoot, input.configDir, ["{prompt}"]),
      sessionIdField: "session_id",
      resumeArgv: claudeArgv(input.binary, input.heldRoot, input.configDir, ["--resume", "{session}", "{prompt}"]),
      timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      resumeWithinMs: input.resumeWithinMs ?? DEFAULT_RESUME_WITHIN_MS,
      // "declares", never "has" (row 114's correction): this label confines nothing. The argv
      // above is the boundary, and the held root is the only directory it opens.
      machine: { repos: [input.heldRoot], egress: "none" },
      // The account rides as ONE variable, never as an argv edit (see the accounts section above).
      ...(account === undefined ? {} : { env: { CLAUDE_CONFIG_DIR: account.dir } }),
    },
  };
};

// ---- finding the runner on this machine -------------------------------------------------

// WHY PATH IS NOT ENOUGH, AND THIS IS NOT DEFENSIVENESS. The desktop app is this door's caller,
// and it is started by launchd, whose environment is not a login shell's: `PATH` there is roughly
// `/usr/bin:/bin:/usr/sbin:/sbin`. That exact gap has already cost a session — a summoned guest
// had no write door because `zettel` was absent from launchd's PATH while being plainly present
// in the developer's terminal. A detector that walked PATH alone would report "Claude Code is not
// installed" on a machine where the person uses it daily, and the sheet would say so in words.
//
// So the search is PATH first (the person's own answer, where they have given one), then the
// places these tools actually install into. First hit wins.
//
// THE SEARCH PATH IS A VALUE, NOT A CONSTANT INSIDE THE LOOKUP, and that is the whole reason this
// is three functions instead of one. The first shape here baked `/opt/homebrew/bin` and
// `/usr/local/bin` into the lookup, which made "not installed" UNTESTABLE on any machine that has
// Claude Code — the not-installed tests passed a bare PATH and a nonexistent home, and still found
// the developer's real binary. A detector whose negative case cannot be exercised is a detector
// whose negative case is unverified.

/** Where these tools install, relative to a home directory. */
const HOME_DIRS = (home: string): readonly string[] => [
  join(home, ".local", "bin"),
  join(home, ".bun", "bin"),
  join(home, ".npm-global", "bin"),
];

/** Machine-wide install locations, searched after PATH and the home directories. */
const SYSTEM_DIRS: readonly string[] = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * Every directory a runner might be in, in preference order: PATH, then the person's own install
 * directories, then the machine-wide ones.
 */
export const searchDirs = (
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): readonly string[] => [
  ...(env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== "" && isAbsolute(dir)),
  ...HOME_DIRS(home),
  ...SYSTEM_DIRS,
];

const isExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
};

/** Where a runner was found, or that it was not. */
export type RunnerFound =
  | { readonly kind: "found"; readonly binary: string }
  | { readonly kind: "not-installed" };

/**
 * Look for one runner's executable in the given directories. Absolute path or nothing —
 * `composeEntry` refuses a relative argv[0], and `readRunnersChecked` would refuse it after that.
 */
export const findRunner = (facts: RunnerFacts, dirs: readonly string[]): RunnerFound => {
  for (const dir of dirs) {
    for (const name of facts.binaries) {
      const candidate = join(dir, name);
      if (isExecutable(candidate)) return { kind: "found", binary: candidate };
    }
  }
  return { kind: "not-installed" };
};

/** One row per known runner: what it is, whether it is here, and whether this door can hire it. */
export interface RunnerSighting extends RunnerFacts {
  readonly found: RunnerFound;
}

export const detectRunners = (dirs: readonly string[] = searchDirs()): readonly RunnerSighting[] =>
  RUNNERS.map((facts) => ({ ...facts, found: findRunner(facts, dirs) }));
