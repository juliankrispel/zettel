import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// A session name ends in the harness's hex discriminator: `confident-pasteur-d734d6`. Six or
// more hex digits, anchored — so an ordinary trailing word like `-review` is never truncated.
// The discriminator is hex and always contains digits (`-d734d6`). Requiring a digit is what
// keeps an ordinary trailing word from being eaten: `team-decade` is spelled entirely from
// a-f, and without this lookahead it would derive `cc/team`.
const SESSION_SUFFIX = /-(?=[0-9a-f]*[0-9])[0-9a-f]{6,}$/;

// Walk up from `from` to the nearest `.git`. A LINKED WORKTREE has `.git` as a FILE
// (`gitdir: …`); the PRIMARY CHECKOUT has it as a DIRECTORY. Only a worktree carries a
// session name worth an identity — the primary would yield `cc/zettel`, which names nothing,
// so it derives null and write verbs refuse.
export const deriveAgent = (from: string): string | null => {
  let dir = from;
  for (;;) {
    const git = join(dir, ".git");
    if (existsSync(git)) {
      if (!statSync(git).isFile()) return null;
      return `cc/${basename(dir).replace(SESSION_SUFFIX, "")}`;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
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
  const rest: string[] = [];
  let flagged: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--agent") { flagged = argv[++i] ?? flagged; continue; }
    if (a.startsWith("--agent=")) { flagged = a.slice("--agent=".length); continue; }
    rest.push(a);
  }
  return { agent: flagged ?? process.env["ZETTEL_AGENT"] ?? deriveAgent(cwd), rest };
};
