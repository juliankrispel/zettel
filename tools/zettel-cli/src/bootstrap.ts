import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";

export const BOOTSTRAP_START = "<!-- zettel:agent-instructions:start -->";
export const BOOTSTRAP_END = "<!-- zettel:agent-instructions:end -->";

export interface BootstrapTargets {
  readonly repo: boolean;
  readonly claude: boolean;
  readonly user: boolean;
}

export interface BootstrapResult {
  readonly path: string;
  readonly action: "created" | "updated" | "already-present" | "skipped";
  readonly note?: string;
}

export interface BootstrapPromptIo {
  readonly ask: (question: string) => Promise<string>;
}

// ONE SOURCE, GATED — this template and the block between the `zettel:agent-instructions`
// markers in this repository's own AGENTS.md must stay byte-identical.
//
// Not a style rule: `upsertBlock` SPLICES between those markers, and AGENTS.md carries them, so a
// template that has drifted does not merely ship stale advice to consumers — the next
// `bootstrap --repo` run inside Zettel overwrites the canonical text with the stale text. That is
// how the pre-row-45 watch instructions reached a consumer repository (row 53), and how AGENTS.md
// went on teaching `--butler` after 0.8.0 removed it.
//
// Edit AGENTS.md, then copy its block here verbatim. `test/bootstrap.test.ts` — "bootstrap does
// not rewrite the canonical instructions this repository carries" — reds while they disagree.
const block = (): string => `${BOOTSTRAP_START}
## Working With Zettel Documents

When asked to work on a \`.zettel\` document, use the \`zettel\` CLI as the collaboration interface.

**Unless the record is signed** — then the CLI reads it but cannot write to it. A signed record's
transactions carry \`tv: 1\`, and no \`zettel\` verb can sign, for any seat, the founder included. Every
write refuses; the refusal names the two doors that do work, with this host's own URL:

- the browser editor — \`zettel edit <dir>\`
- the MCP door — \`claude mcp add --transport http colophon <url>\` (\`zettel serve\` prints the url)

Through MCP the write tools are \`zettel_reply\`, \`zettel_append\`, \`zettel_revise\` and their
siblings, and your seat needs a grant in that record before any of them land. If it holds none,
that door refuses by name and points at \`zettel_grant\`, which a member runs for you. Do not go
looking for a program called Colophon or Kasten: neither is a binary, and the MCP door is served
by a \`zettel serve\` that is very likely already running.

Default flow:
1. Choose a seat that names this exact agent for the person you work with, not the human collaborator and not just the agent product. Prefer an assigned session seat. Otherwise propose \`namespace/purpose\` — the purpose is what the person would call you out loud, such as \`cc/perf\` or \`cc/release-notes\`, never a random suffix — and ask the person to confirm the name before your first write; then \`zettel_introduce\` it with one line on what you are for, or the door refuses your first write as a stranger until you do. An agent never writes as the person: the person's seat belongs to the browser, and the MCP door refuses a bare human seat. Reuse the same seat in later sessions for the same purpose; mint a new one only for a new purpose. Do not reuse a live seat: the butler refuses a second connection that claims the same seat. This refusal stands for agents; the browser editor shares a human seat across tabs by asking for it, and a tab that fell behind is refused and told to reload.
2. Live collaboration has one lifecycle, and you own it: you hold your own seat. Connect over the MCP door, \`zettel_introduce\` your seat, then hold it with \`zettel_wait\` — nothing starts you, and nothing waits on your behalf. Holding a seat means accepting delivery: a mention of your seat arrives at your wait, and a seat nobody is holding is reported by name rather than summoning anyone. Do not start, restart or monitor the server from a document turn; that is the person's concern. Never claim to be waiting unless you are actually parked on \`zettel_wait\`.
   Use the exact \`file\` supplied with a wake when answering it; do not guess a thread handle. If no wake was supplied, work on the document request already in this turn.
3. Read the document with \`zettel read <dir>\` and comments with \`zettel read <dir> --comments\`.
4. Read block handles with \`zettel read <dir> --handles\` when anchoring a comment.
   Handles are copy-paste, everywhere, always — the handle's grain decides what a verb
   acts on, and a verb that cannot take the grain you have refuses by naming the verb
   that can.
5. Treat a wake as the start of a turn, not the end. \`answer\` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via \`zettel answer\` or \`zettel reply\` — do not only finish in chat.
   - Read \`zettel --agent <seat> read <dir> --unanswered\` before ending the turn. Continue while another person still has the last word in an involved thread, and report or explicitly defer assigned work on-thread.
   - Decide for yourself whether another turn is owed, from the record: after answering, read \`zettel --agent <seat> read <dir> --unanswered\`, and go back to \`zettel_wait\` while anything is still owed. Nothing outside you decides this.
6. Keep the model-facing turn vocabulary to read, write, answer, and resolve. Read through \`zettel read\`; write and answer through the documented record verbs — the \`zettel\` CLI on an unsigned record, the MCP tools on a signed one; resolve only when the conversation actually calls for resolution. Never edit transaction JSON directly.
7. One answer is one reply, where it was asked: in the thread's main list for a top-level question, or replying to the branch root for a question inside a branch. Keep the answer together. File suggested edits after the answer and attach each to that existing reply, so they form one group under it.
8. When you need a human decision, pose it as a question: one list-item saying the question in a single sentence, with a nested list of two to four options under it, and your recommendation marked. Do not bury a question in a paragraph. One question per list-item. The asker is the block's author — the ruling will mention you.
9. Read the exact turn that asked for your answer, but distinguish it from placement: reply to the branch root when asked inside a branch; otherwise target the thread and omit the reply reference. A new point stays top-level.

Do not run \`zettel edit\`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
${BOOTSTRAP_END}`;

export const findRepoRoot = (from: string = process.cwd()): string | null => {
  let dir = resolve(from);
  try {
    if (existsSync(dir) && !statSync(dir).isDirectory()) dir = dirname(dir);
  } catch {
    dir = dirname(dir);
  }
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

const read = (path: string): string | null => {
  try { return readFileSync(path, "utf8"); } catch { return null; }
};

/**
 * Missing, stale, or current — the three states a repository's agent instructions can be in.
 *
 * Row 56. The predicate this replaced asked only whether the MARKERS were there, so a block that
 * had drifted from the template this binary ships passed as fine. That is how a bootstrapped repo
 * went on teaching `--butler` after 0.8.0 removed it, and how a sitting ran for an hour on
 * pre-row-45 watch advice.
 *
 * Detection is by CONTENT, not by a version stamp in the marker. Same argument `version.ts` makes
 * for the build sha: a derived answer cannot be forgotten, and a stamp would be a second bump
 * rule to forget beside the changelog's. It does mean a cosmetic edit reads as stale — which
 * costs nothing, since `upsertBlock` rewrites the whole region regardless.
 */
export type AgentInstructionsState = "missing" | "stale" | "current";

export const agentInstructionsState = (root: string): AgentInstructionsState => {
  const current = block();
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const text = read(join(root, file));
    if (text === null) continue;
    const start = text.indexOf(BOOTSTRAP_START);
    const end = text.indexOf(BOOTSTRAP_END);
    if (start < 0 || end < start) continue;
    // First file that carries the block decides, so the answer does not depend on read order.
    return text.slice(start, end + BOOTSTRAP_END.length) === current ? "current" : "stale";
  }
  return "missing";
};

export const hasZettelAgentInstructions = (root: string): boolean =>
  agentInstructionsState(root) !== "missing";

const upsertBlock = (path: string): BootstrapResult => {
  const nextBlock = block();
  const existing = read(path);
  if (existing === null) {
    writeFileSync(path, `# Agent Instructions\n\n${nextBlock}\n`);
    return { path, action: "created" };
  }

  const start = existing.indexOf(BOOTSTRAP_START);
  const end = existing.indexOf(BOOTSTRAP_END);
  if (start >= 0 && end >= start) {
    const after = end + BOOTSTRAP_END.length;
    const next = `${existing.slice(0, start).replace(/\s*$/, "\n\n")}${nextBlock}${existing.slice(after).replace(/^\s*/, "\n\n")}`;
    if (next === existing) return { path, action: "already-present" };
    writeFileSync(path, next);
    return { path, action: "updated" };
  }

  writeFileSync(path, `${existing.replace(/\s*$/, "\n\n")}${nextBlock}\n`);
  return { path, action: "updated" };
};

const ensureClaudeBridge = (root: string): BootstrapResult => {
  const path = join(root, "CLAUDE.md");
  const existing = read(path);
  if (existing === null) {
    writeFileSync(path, `# CLAUDE.md\n\n@AGENTS.md\n`);
    return { path, action: "created" };
  }
  if (existing.includes("@AGENTS.md")) return { path, action: "already-present" };
  const lines = existing.split("\n");
  const insertAt = lines[0]?.trim().startsWith("#") ? 1 : 0;
  lines.splice(insertAt, 0, "", "@AGENTS.md");
  writeFileSync(path, lines.join("\n").replace(/\n{3,}/, "\n\n"));
  return { path, action: "updated", note: "added @AGENTS.md bridge for Claude Code" };
};

export const codexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  (env === process.env ? process.env["CODEX_HOME"] : env["CODEX_HOME"])?.trim()
    ? (env === process.env ? process.env["CODEX_HOME"] : env["CODEX_HOME"])!
    : join(homedir(), ".codex");

export const bootstrapCheck = (cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] => {
  const root = findRepoRoot(cwd);
  const lines: string[] = [];
  if (root === null) lines.push("repo instructions: no git repository found");
  else lines.push(`repo instructions: ${agentInstructionsState(root)} (${join(root, "AGENTS.md")})`);

  const userAgents = join(codexHome(env), "AGENTS.md");
  const userText = read(userAgents);
  lines.push(`codex user instructions: ${userText?.includes(BOOTSTRAP_START) === true ? "present" : "missing"} (${userAgents})`);
  return lines;
};

export const cmdBootstrap = (targets: BootstrapTargets, cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): BootstrapResult[] => {
  const results: BootstrapResult[] = [];
  const root = findRepoRoot(cwd);
  if ((targets.repo || targets.claude) && root === null) {
    throw new Error("zettel bootstrap: no git repository found; run from inside the repo or use --user");
  }
  if (targets.repo) results.push(upsertBlock(join(root!, "AGENTS.md")));
  if (targets.claude) results.push(ensureClaudeBridge(root!));
  if (targets.user) {
    const home = codexHome(env);
    mkdirSync(home, { recursive: true });
    results.push(upsertBlock(join(home, "AGENTS.md")));
  }
  return results;
};

const yesNo = (answer: string, fallback: boolean): boolean => {
  const s = answer.trim().toLowerCase();
  if (s === "") return fallback;
  if (["y", "yes"].includes(s)) return true;
  if (["n", "no"].includes(s)) return false;
  return fallback;
};

export const promptBootstrapTargets = async (io?: BootstrapPromptIo): Promise<BootstrapTargets> => {
  if (io) {
    return {
      repo: yesNo(await io.ask("Local repo AGENTS.md? [Y/n] "), true),
      claude: yesNo(await io.ask("Claude bridge in CLAUDE.md? [Y/n] "), true),
      user: yesNo(await io.ask("Codex user AGENTS.md? [y/N] "), false),
    };
  }

  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return {
      repo: yesNo(await rl.question("Local repo AGENTS.md? [Y/n] "), true),
      claude: yesNo(await rl.question("Claude bridge in CLAUDE.md? [Y/n] "), true),
      user: yesNo(await rl.question("Codex user AGENTS.md? [y/N] "), false),
    };
  } finally {
    rl.close();
  }
};

export const bootstrapWarning = (verb: string, dir: string | undefined): string | null => {
  const warnedVerbs = new Set(["init", "read", "append", "comment", "reply", "resolve", "react", "retract", "watch", "edit", "seat"]);
  if (!warnedVerbs.has(verb)) return null;
  const root = findRepoRoot(dir ?? process.cwd()) ?? findRepoRoot(process.cwd());
  if (root === null) return null;
  const state = agentInstructionsState(root);
  if (state === "current") return null;
  if (state === "missing") {
    return [
      `zettel: this repo has no zettel agent instructions (${join(root, "AGENTS.md")}).`,
      "zettel: run 'zettel bootstrap --repo' so agents know to use read/comment/reply/append instead of the browser editor.",
    ].join("\n");
  }
  // Deliberately fires in repositories that merely USE Zettel — the boundary row 54 drew around
  // the staleness warning does not apply here, and the difference is worth keeping in sight so
  // that closing one is not mistaken for a reason to close the other. That warning graded someone
  // else's git history against our build and could not be acted on; this compares their copy of
  // OUR text against the copy this binary ships, and one command ends it for good.
  return [
    `zettel: this repo's zettel agent instructions are out of date (${join(root, "AGENTS.md")}).`,
    "zettel: run 'zettel bootstrap --repo' to update them. It rewrites only the block between the " +
      "zettel:agent-instructions markers; the rest of the file is left alone.",
  ].join("\n");
};
