import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Blank-or-whitespace is treated as absent at every step of the resolution chain: `??` only
// falls through on null/undefined, so `--agent ""` or `ZETTEL_AGENT=` would otherwise flow
// through as a "valid" identity — one that then fails to round-trip through the txn-filename
// grammar (RANGE_TOKEN in doc-dir.ts, TXN_NAME in the butler) and leaves the session's counter
// stuck at 0 forever. Coercing blank to null here means the SAME refusal that guards a truly
// unset identity also guards a deliberately-or-accidentally emptied one.
const nonBlank = (s: string | null | undefined): string | null =>
  s !== null && s !== undefined && s.trim() !== "" ? s : null;

// Walk up from `from` to the nearest `.git`. A LINKED WORKTREE has `.git` as a FILE
// (`gitdir: …`); the PRIMARY CHECKOUT has it as a DIRECTORY. Only a worktree carries a
// session name worth an identity — the primary would yield `cc/zettel`, which names nothing,
// so it derives null and write verbs refuse.
//
// No suffix-stripping: `cc/<worktree-basename>` verbatim, whatever that basename is. This used
// to try to guess and trim the harness's session discriminator, and got it wrong twice — once
// eating an ordinary trailing word (`team-decade` -> `cc/team`), then again on a narrower guess
// (`team-facade2` -> `cc/team`, `release-202401` -> `cc/release`). Every further narrowing is
// just one more regex's opinion about what a human meant by a directory name, and the output
// here becomes permanent, unrepairable `meta.agent` attribution. An explicit `--agent` or
// `ZETTEL_AGENT` is a decision a PERSON made; a stripped derived name is a decision a REGEX
// made — only the former belongs in a record that can never be corrected, only annotated.
export const deriveAgent = (from: string): string | null => {
  let dir = from;
  for (;;) {
    const git = join(dir, ".git");
    if (existsSync(git)) {
      if (!statSync(git).isFile()) return null;
      return `cc/${basename(dir)}`;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

// Pull `--name <value>` / `--name=<value>` OUT of argv, returning the value and an argv with both
// the flag and its value removed. Last occurrence wins; a trailing `--name` with nothing after it
// leaves the previous value alone rather than clobbering it with undefined.
//
// This exists as its own function because the alternative is what index.ts actually did for
// `--butler`: find the flag by index, read the next element, and leave BOTH in argv. `watch`
// survived that because it reads no positionals — but the moment a verb with positional arguments
// took an option, its value became a positional. Measured, not feared: `reply <dir> <thread>
// "just a note" --butler http://…` appended the URL to the reply text and it landed in the record.
// One extractor for every option means a second option cannot invent a second convention.
export const readOption = (
  argv: readonly string[],
  name: string,
): { value: string | null; rest: string[] } => {
  const bare = `--${name}`;
  const eq = `${bare}=`;
  const rest: string[] = [];
  let value: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === bare) { value = argv[++i] ?? value; continue; }
    if (a.startsWith(eq)) { value = a.slice(eq.length); continue; }
    rest.push(a);
  }
  return { value, rest };
};

// Extract the acting agent from argv without disturbing positional order. Resolution order:
// `--agent <id>` / `--agent=<id>`, then env `ZETTEL_AGENT`, then derivation from the session's
// worktree, then NULL. The agent flows into meta.agent, the id allocator, and the txn filename
// (client-core.ts), so this one choke point governs attribution for every verb — which is why
// it may return null rather than a default: an unnamed session must not land in a shared seat.
export const readAgent = (
  argv: readonly string[],
  cwd: string = process.cwd(),
): { agent: string | null; rest: string[] } => {
  const { value, rest } = readOption(argv, "agent");
  return { agent: nonBlank(value) ?? nonBlank(process.env["ZETTEL_AGENT"]) ?? deriveAgent(cwd), rest };
};
