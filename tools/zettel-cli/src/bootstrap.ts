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

const block = (): string => `${BOOTSTRAP_START}
## Working With Zettel Documents

When asked to work on a \`.zettel\` document, use the \`zettel\` CLI as the collaboration interface.

Default flow:
1. Choose a seat that identifies this exact agent session, not the human collaborator and not just the agent product. Prefer an assigned session seat; otherwise mint a fresh one under the agent's namespace, such as \`agent/session-7f3a\`. Reuse an existing seat only when explicitly resuming that same session. Do not reuse a live seat: the butler refuses a second connection that claims the same seat.
2. For live collaboration, start in foreground watch mode and pass the seat explicitly before the verb, for example \`zettel --agent agent/session-7f3a watch <dir> --server <origin> --next --json\`. Do not rely on a stored local seat.
   \`--next\` is intentionally one-shot: after it wakes, read the document and comments, then \`zettel --agent <seat> answer --server <origin> <dir> <wake-file> <reply>\`. Use the \`file\` field from the wake JSON as \`<wake-file>\`; do not guess a thread handle.
3. Read the document with \`zettel read <dir>\` and comments with \`zettel read <dir> --comments\`.
4. Read block handles with \`zettel read <dir> --handles\` when anchoring a comment.
   Handles are copy-paste, everywhere, always — the handle's grain decides what a verb
   acts on, and a verb that cannot take the grain you have refuses by naming the verb
   that can.
5. Treat a wake as the start of a turn, not the end. \`answer\` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via \`zettel answer\` or \`zettel reply\` — do not only finish in chat.
   - Resume watch only while idle or waiting on a human. Do not treat \`resume watch\` as the next action when work was assigned.
6. Write only through \`zettel append\`, \`zettel comment\`, \`zettel reply\`, or \`zettel answer\`.
7. A reply is a turn, and a turn is one point. When an answer has depth, send it as several turns rather than one slab: separate the beats with a line of exactly \`---\` and one \`reply\`/\`answer\` invocation files one reply per beat. Each beat gets its own handle, so a human can answer the third point without addressing the other three.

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

export const hasZettelAgentInstructions = (root: string): boolean => {
  const agents = read(join(root, "AGENTS.md"));
  if (agents?.includes(BOOTSTRAP_START) && agents.includes(BOOTSTRAP_END)) return true;
  const claude = read(join(root, "CLAUDE.md"));
  return claude?.includes(BOOTSTRAP_START) === true && claude.includes(BOOTSTRAP_END);
};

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
  else lines.push(`repo instructions: ${hasZettelAgentInstructions(root) ? "present" : "missing"} (${join(root, "AGENTS.md")})`);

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
  if (root === null || hasZettelAgentInstructions(root)) return null;
  return [
    `zettel: this repo has no zettel agent instructions (${join(root, "AGENTS.md")}).`,
    "zettel: run 'zettel bootstrap --repo' so agents know to use read/comment/reply/append instead of the browser editor.",
  ].join("\n");
};
