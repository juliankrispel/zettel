import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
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

export type SeatSource = "flag" | "env" | "worktree" | "file" | "prompt";
export interface SeatRead { readonly seat: string; readonly source: SeatSource }

const SEAT_FILE = ".seat";

// Blank-or-whitespace is ABSENT, never an identity -- the same coercion args.ts applies to
// --agent and ZETTEL_AGENT, for the same reason: an empty seat fails to round-trip through the
// txn-filename grammar and leaves the counter stuck at 0 forever.
const nonBlank = (s: string | null | undefined): string | null =>
  s !== null && s !== undefined && s.trim() !== "" ? s.trim() : null;

export const readSeatFile = (dir: string): string | null => {
  const p = join(dir, SEAT_FILE);
  if (!existsSync(p)) return null;
  try {
    return nonBlank(readFileSync(p, "utf8"));
  } catch {
    return null; // unreadable is absent: identity degrades to the chain, it never errors
  }
};

// The .gitignore is NOT tidiness -- it is the invariant. base.json and txns/ travel between
// people over sneakernet (docs/sneakernet-collab.md). If .seat travelled with them, everyone
// who cloned the repo would inherit ONE identity and write as each other: the abolished shared
// default, restored through the side door. Identity is per-machine, per-person, local.
export const writeSeatFile = (dir: string, seat: string): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SEAT_FILE), `${seat}\n`);
  const gi = join(dir, ".gitignore");
  const existing = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  if (!/^\.seat$/m.test(existing)) {
    appendFileSync(gi, `${existing && !existing.endsWith("\n") ? "\n" : ""}.seat\n`);
  }
};

export const describeSource = (s: SeatSource): string => {
  switch (s) {
    case "flag": return "from --agent";
    case "env": return "from ZETTEL_AGENT";
    case "worktree": return "derived from the git worktree name";
    case "file": return `from ${SEAT_FILE}`;
    case "prompt": return "chosen at init";
  }
};

/**
 * The resolution chain: --agent -> ZETTEL_AGENT -> worktree -> <dir>/.seat -> null.
 *
 * `deriveAgent` sits ABOVE the stored seat deliberately. A worktree identity is a SESSION's
 * claim about itself; a .seat is a DIRECTORY's stored default. A session that knows its own
 * name must not inherit the directory's.
 *
 * `env`/`derived` are injected rather than read here so the order is testable without mutating
 * process.env or chdir-ing into a fixture worktree.
 */
export const resolveSeat = (
  dir: string | null,
  fromArgv: string | null,
  opts?: { env?: string | null; derived?: string | null },
): SeatRead | null => {
  const flag = nonBlank(fromArgv);
  if (flag) return { seat: flag, source: "flag" };
  const env = nonBlank(opts?.env !== undefined ? opts.env : process.env["ZETTEL_AGENT"]);
  if (env) return { seat: env, source: "env" };
  const derived = nonBlank(opts?.derived !== undefined ? opts.derived : deriveAgent(process.cwd()));
  if (derived) return { seat: derived, source: "worktree" };
  if (dir !== null) {
    const file = readSeatFile(dir);
    if (file) return { seat: file, source: "file" };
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
 * `opts` is injected for the same reason it is in resolveSeat: so the five sources are
 * testable without mutating process.env or chdir-ing into a fixture worktree.
 */
export const cmdSeat = (
  dir: string,
  next: string | undefined,
  fromArgv: string | null,
  opts?: { env?: string | null; derived?: string | null },
): void => {
  const before = resolveSeat(dir, fromArgv, opts);

  if (next === undefined) {
    if (before === null) {
      console.log(`no seat set for ${dir}`);
      console.error(`zettel: set one with 'zettel seat ${dir} <name>' (or run 'zettel init' in a new record, which asks).`);
      return;
    }
    console.log(`${before.seat}  (${describeSource(before.source)})`);
    return;
  }

  const previous = readSeatFile(dir);
  writeSeatFile(dir, next);
  console.log(`seat for ${dir} is now ${next}${previous && previous !== next ? `  (was ${previous})` : ""}`);

  // A shadowing override means the file we just wrote will not be what the next command uses.
  // Saying nothing here would make the write look successful and behave like a no-op.
  if (before !== null && before.source !== "file" && before.seat !== next) {
    console.error(
      `zettel: heads up — writes will still use ${before.seat} (${describeSource(before.source)}), ` +
      `which takes priority over ${SEAT_FILE}.`,
    );
  }
};
