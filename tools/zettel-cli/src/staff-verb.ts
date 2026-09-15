import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import { commandArgv, validRunnerCommand, type RunnerCommand } from "../../butler/src/runner-command.ts";
// `zettel staff` and `zettel staff hire` — the trusted door row 115 rules.
//
// WHY THIS IS ONE VERB AND NOT THREE CALLS FROM THE APP. The desktop side already learned this
// lesson once: `first_run::save` runs `seat --global` and `roots add` back to back and has to
// restore the previous bytes by hand when the second fails, under a comment reading "Two CLI verbs
// aren't a transaction." Hiring touches three things — the MCP config, `runners.json`, and the
// staff's notebook — so as three invocations it would need a three-way rollback in Rust. As one
// verb it needs none: everything that can refuse is checked BEFORE anything is written, and the
// one step that can still fail afterwards (the notebook) is not fatal by design, below.
//
// The person chooses a runner and optionally a command name. The CLI validates that name;
// staff-hire.ts supplies the arguments and the supervisor keeps prompts out of shell source.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { join } from "node:path";
import { SEAT_GRAMMAR, normalizeSeat } from "@zettel/collaboration";
import { defaultConfigDir, readGlobalSeat } from "./seat.ts";
import { custodyHandlers, defaultHeldRoot } from "./custody.ts";
import { defaultKeysRoot, listIntroductions, type Introduction } from "./keystore.ts";
import { grantAtDoor } from "./identity-door.ts";
import { readRootsChecked } from "./roots.ts";
import { resolve as resolveShelfName, scan, shelve } from "./shelf.ts";
import { ensureNotebook } from "./notebooks.ts";
import { mcpDoorUrl } from "./serve-config.ts";
import { readRunnersChecked, runnersPath, type RunnerEntry } from "./runners-config.ts";
import type { NotebookHome } from "./notebooks.ts";
import {
  MCP_CONFIG_NAME, accountNamed, composeEntry, discoverAccounts, findRunner, mcpConfigFor, runnerFacts, searchDirs, seatFor,
  type Account, type RunnerKind, type RunnerSighting,
} from "./staff-hire.ts";
import { RUNNERS } from "./staff-hire.ts";

export interface HireDeps {
  readonly command?: string;
  readonly seat?: string;
  readonly configDir: string;
  readonly heldRoot: string;
  /** This host's MCP door URL, written into the config the runner reads (see `mcpDoorUrl`). */
  readonly mcpDoor: string;
  /** Where to look for the runner executable. */
  readonly dirs?: readonly string[];
  /**
   * Mint the staff's notebook (row 113). Injected rather than imported so this verb can be
   * exercised without custody, and so the caller owns the seat/keys wiring it needs.
   */
  readonly notebook?: (seat: string) => NotebookHome;
  /** Which Claude account the staff answers from — a label or an absolute directory (`--account`). */
  readonly account?: string;
  /** Where accounts are discovered from; injected so a test can stand up a home of its own. */
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface Hired {
  readonly kind: "hired";
  readonly seat: string;
  readonly binary: string;
  /** The account the entry was composed for (the default when none was named). */
  readonly account: Account;
  readonly entry: RunnerEntry;
  readonly runnersPath: string;
  readonly mcpConfigPath: string;
  readonly mcpConfigWritten: boolean;
  /** What became of the notebook: minted, already there, or refused with its reason. */
  readonly notebook: NotebookHome | { readonly kind: "not-attempted" };
}

export type HireResult = Hired | { readonly kind: "refused"; readonly reason: string };

const refuse = (reason: string): HireResult => ({ kind: "refused", reason });

/**
 * Hire a staff: one seat, one runner entry, one MCP config, one notebook.
 *
 * EVERY REFUSAL HAPPENS BEFORE THE FIRST WRITE. The order below is the whole transaction story —
 * runner known, runner hireable, runner present, name mintable, config readable, seat free, entry
 * composable — and only then does anything touch the disk.
 */
export const performHire = (name: string, kind: RunnerKind, deps: HireDeps): HireResult => {
  const facts = runnerFacts(kind);
  if (!facts.hireable) return refuse(facts.instead ?? `${facts.label} cannot be hired through this door.`);

  let command: RunnerCommand | undefined;
  if (deps.command !== undefined) {
    if (deps.account !== undefined) return refuse("Choose a command or an account, not both.");
    command = { name: deps.command.trim(), shell: (deps.env ?? process.env)["SHELL"] ?? userInfo().shell ?? "/bin/zsh" };
    if (!validRunnerCommand(command)) return refuse("Enter a single command name, such as claude or claude-work. Shell aliases and functions require zsh or bash.");
    const probe = commandArgv(command, ["--version"]);
    const check = spawnSync(probe[0]!, probe.slice(1), {
      cwd: deps.heldRoot, env: deps.env ?? process.env, encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024,
    });
    if (check.error !== undefined || check.status !== 0) {
      const reason = check.error?.message ?? check.stderr.trim() ?? "";
      return refuse(`${command.name} could not start from the records folder. ${reason.slice(0, 500) || "Check that it works in a new terminal, then try again."}`);
    }
    if (!check.stdout.includes("Claude Code")) return refuse(`${command.name} did not identify itself as Claude Code. Choose the command you use to start Claude Code.`);
  }
  const found = command === undefined ? findRunner(facts, deps.dirs ?? searchDirs())
    : { kind: "found" as const, binary: command.name };
  if (found.kind !== "found") {
    return refuse(`${facts.label} is not installed — no ${facts.binaries.join(" or ")} on PATH or in the usual places.`);
  }

  if (deps.seat !== undefined && (normalizeSeat(deps.seat) !== deps.seat || !deps.seat.includes("/"))) {
    return refuse(`staffing requires an exact namespaced seat; ${SEAT_GRAMMAR}`);
  }
  const seat = deps.seat ?? seatFor(name, kind);
  if (seat === null) return refuse(`${JSON.stringify(name)} leaves no seat that can be minted; ${SEAT_GRAMMAR}`);

  // A file we cannot parse is a file we must not rewrite: it holds runner entries somebody wrote
  // by hand, and appending to a misparse would drop them silently.
  const existing = readRunnersChecked({ configDir: deps.configDir });
  if (existing.kind === "unreadable") return refuse(existing.reason);
  if (existing.entries.some((entry) => entry.seat === seat)) {
    return refuse(`${seat} already works here — pick another name, or let them go first.`);
  }

  // The account is resolved BEFORE the first write like every other refusal: an unknown label is
  // named back with the ones this machine has, so the person can pick rather than guess.
  const accounts = discoverAccounts(deps.home, deps.env);
  const account = accountNamed(deps.account, accounts);
  if (account === null) {
    return refuse(`no account named ${JSON.stringify(deps.account ?? "")} on this machine — it has ${accounts.map((a) => a.label).join(", ")}.`);
  }

  const composed = composeEntry({
    ...(command === undefined ? {} : { command }),
    seat, binary: found.binary, heldRoot: deps.heldRoot, configDir: deps.configDir, account,
  });
  if (composed.kind === "refused") return refuse(composed.reason);

  // ---- writes begin here ------------------------------------------------------------------

  const mcpPath = join(deps.configDir, MCP_CONFIG_NAME);
  // Create-if-absent, never overwrite: the runner's MCP config is a file a person may have
  // edited (a second server, a different door), and hiring a colleague is no reason to discard
  // that. The receipt says which happened, so a wrong origin is visible rather than assumed.
  let mcpConfigWritten = false;
  try {
    readFileSync(mcpPath);
  } catch {
    mkdirSync(dirname(mcpPath), { recursive: true });
    writeFileSync(mcpPath, mcpConfigFor(deps.mcpDoor));
    mcpConfigWritten = true;
  }

  const path = runnersPath({ configDir: deps.configDir });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify([...existing.entries, composed.entry], null, 2) + "\n");

  // THE NOTEBOOK IS NOT FATAL, AND THAT IS A RULING, NOT A SHRUG. Row 113 gives notebook creation
  // TWO homes — at hire, and create-if-absent at the supervisor's cold start — precisely so a
  // staff hired before the door existed still gets one. Since the second home exists, a notebook
  // this verb could not mint (no custody on this host, no seat of the person's own) is a thing to
  // REPORT, not a reason to refuse a hire that otherwise succeeded and will answer.
  const notebook = deps.notebook === undefined ? { kind: "not-attempted" as const } : deps.notebook(seat);

  return {
    kind: "hired", seat, binary: found.binary, account, entry: composed.entry,
    runnersPath: path, mcpConfigPath: mcpPath, mcpConfigWritten, notebook,
  };
};

/** The label of the account an entry answers from, or the directory itself when it is not one this machine lists. */
export const accountLabelOf = (entry: RunnerEntry, accounts: readonly Account[]): string => {
  const dir = entry.env?.["CLAUDE_CONFIG_DIR"];
  if (dir === undefined) return accounts.find((a) => a.default)?.label ?? "default";
  return accounts.find((a) => a.dir === dir)?.label ?? dir;
};

/** What `zettel staff` prints: who works here, and which runners this machine has. */
export interface StaffListing {
  readonly seats: readonly string[];
  /** Each staff with the account it answers from. */
  readonly hired: readonly { readonly seat: string; readonly account: string; readonly command?: string }[];
  /** The Claude accounts this machine has, the default first. */
  readonly accounts: readonly Account[];
  readonly runners: readonly RunnerSighting[];
  /** Seats this host has met through `zettel_introduce` and not hired, with what each said it is for. */
  readonly introduced: readonly Introduction[];
}

export const staffListing = (
  deps: {
    readonly configDir?: string; readonly dirs?: readonly string[]; readonly keysRoot?: string;
    readonly home?: string; readonly env?: NodeJS.ProcessEnv;
  } = {},
): StaffListing | { readonly kind: "refused"; readonly reason: string } => {
  const read = readRunnersChecked(deps.configDir === undefined ? {} : { configDir: deps.configDir });
  if (read.kind === "unreadable") return { kind: "refused", reason: read.reason };
  const dirs = deps.dirs ?? searchDirs();
  const accounts = discoverAccounts(deps.home, deps.env);
  return {
    seats: read.entries.map((entry) => entry.seat),
    hired: read.entries.map((entry) => ({ seat: entry.seat, account: accountLabelOf(entry, accounts), ...(entry.command === undefined ? {} : { command: entry.command.name }) })),
    accounts,
    runners: RUNNERS.map((facts) => ({ ...facts, found: findRunner(facts, dirs) })),
    // Seats this host has MET but not hired: sessions that introduced themselves through
    // `zettel_introduce`, each with the one line it gave. A hired seat is listed above instead.
    introduced: listIntroductions(deps.keysRoot ?? defaultKeysRoot()).filter((i) => !read.entries.some((e) => e.seat === i.seat)),
  };
};


/**
 * THE NOTEBOOK MINTER, wired the way `zettel serve` wires it (serve-verb.ts `notebookFor`).
 *
 * Founded by THIS HOST'S OWN SEAT, never by the staff: the person who owns the Mac owns the
 * standing instructions, and a notebook founded under the agent's name would make the agent the
 * authority on what it has been told to do. `ensureNotebook` enforces both halves of that (it
 * refuses a null owner, and refuses an owner equal to the seat); this function's whole job is to
 * hand it the four things it needs.
 *
 * It never throws. A hire whose notebook could not be minted is reported and stands — row 113
 * gives notebook creation a second home at the supervisor's cold start, which is exactly why
 * this one is allowed to fail.
 */
const notebookMinter = (heldRoot: string, configDir: string) => (seat: string): NotebookHome => {
  try {
    const keysRoot = defaultKeysRoot();
    const read = readRootsChecked({ configDir });
    const roots = read.kind === "ok" ? read.roots : [];
    const ctx = {
      resolveDir: (name: string): { readonly dir: string } | null => {
        try {
          const found = resolveShelfName(shelve(scan([...roots, heldRoot]).docs), name);
          return found.kind === "one" ? { dir: found.doc.path } : null;
        } catch { return null; }
      },
    };
    return ensureNotebook({
      seat,
      owner: readGlobalSeat()?.seat ?? null,
      custody: custodyHandlers(heldRoot, { keysRoot, humanSeat: () => readGlobalSeat()?.seat ?? null }),
      resolveDir: ctx.resolveDir,
      grant: (args) => grantAtDoor(ctx, keysRoot)(args),
    });
  } catch (err) {
    return { kind: "refused", reason: (err as Error).message };
  }
};

// ---- the verb body ------------------------------------------------------------------------

/**
 * `zettel staff` and `zettel staff hire <name>`.
 *
 * `sub` is the SECOND positional — what index.ts calls `dir` — because that is the shape
 * `serve install` and `roots add` already use. There is no sub-verb dispatcher on this CLI, and
 * giving `staff` one would make it the only verb with its own grammar.
 */
export const cmdStaff = (
  sub: string | undefined,
  rest: readonly string[],
  flags: ReadonlySet<string>,
  options: Readonly<Record<string, string>>,
  usage: () => never,
  deps?: Partial<HireDeps> & { readonly log?: (line: string) => void; readonly keysRoot?: string },
): void => {
  const log = deps?.log ?? ((line: string) => console.log(line));
  const configDir = deps?.configDir ?? options["config-dir"] ?? defaultConfigDir();
  const dirs = deps?.dirs;

  if (sub === undefined) {
    if (rest.length > 0) usage();
    const listing = staffListing({ configDir, ...(dirs === undefined ? {} : { dirs }), keysRoot: deps?.keysRoot ?? defaultKeysRoot() });
    if ("kind" in listing) throw new Error(listing.reason);
    if (flags.has("json")) { log(JSON.stringify(listing, null, 2)); return; }
    log(listing.hired.length === 0
      ? "nobody works here yet — 'zettel staff hire <name>' takes someone on."
      : listing.hired.map((row) => `  ${row.seat}${row.command !== undefined ? `  (command: ${row.command})` : row.account === "default" ? "" : `  (answers from: ${row.account})`}`).join("\n"));
    log("");
    for (const runner of listing.runners) {
      // A runner that is missing SAYS SO rather than being left out: "nobody is listed" and "the
      // tool is not installed" are different problems, and a list that omits the second makes
      // the first the only story a reader can tell.
      const where = runner.found.kind === "found" ? runner.found.binary : "not installed";
      const note = runner.hireable ? "" : `  (${runner.instead ?? "cannot be hired here"})`;
      log(`  ${runner.label.padEnd(12)} ${where}${note}`);
    }
    if (listing.accounts.length > 1) {
      log("");
      log(`accounts on this Mac: ${listing.accounts.map((a) => a.label).join(", ")}  ('zettel staff hire <name> --account <label>')`);
    }
    if (listing.introduced.length > 0) {
      log("");
      log("met here, not hired (introduced themselves through the MCP door):");
      for (const seat of listing.introduced) log(`  ${seat.seat}  — ${seat.purpose}`);
    }
    return;
  }

  if (sub !== "hire") usage();
  const name = rest.join(" ").trim();
  if (name === "") usage();

  const kind = (options["runner"] ?? "claude") as RunnerKind;
  if (!RUNNERS.some((runner) => runner.kind === kind)) {
    throw new Error(`unknown runner ${JSON.stringify(kind)} — this host knows ${RUNNERS.map((r) => r.kind).join(", ")}.`);
  }

  const heldRoot = deps?.heldRoot ?? defaultHeldRoot();
  const result = performHire(name, kind, {
    configDir,
    heldRoot,
    mcpDoor: deps?.mcpDoor ?? mcpDoorUrl({ configDir }),
    ...(dirs === undefined ? {} : { dirs }),
    ...(options["seat"] === undefined ? {} : { seat: options["seat"] }),
    ...(options["command"] === undefined ? {} : { command: options["command"] }),
    ...(options["account"] === undefined ? {} : { account: options["account"] }),
    notebook: deps?.notebook ?? notebookMinter(heldRoot, configDir),
  });
  if (result.kind === "refused") throw new Error(result.reason);

  log(`hired ${result.seat}`);
  log(`  runs      ${result.binary}`);
  if (!result.account.default) log(`  account   ${result.account.label} (${result.account.dir})`);
  log(`  entry     ${result.runnersPath}`);
  log(`  mcp       ${result.mcpConfigPath}${result.mcpConfigWritten ? " (written)" : " (already there, left alone)"}`);
  log(result.notebook.kind === "ready"
    ? `  notebook  ${result.notebook.name}${result.notebook.created ? "" : " (already there)"}`
    : result.notebook.kind === "refused"
      ? `  notebook  not created: ${result.notebook.reason} — this host will mint it on their first run.`
      : "  notebook  not attempted here");
  log("");
  log(`Name ${result.seat} in a document to summon them.`);
};
