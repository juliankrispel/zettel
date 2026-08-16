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

Default flow:
1. Choose a seat that identifies this exact agent session, not the human collaborator and not just the agent product. Prefer an assigned session seat; otherwise mint a fresh one under the agent's namespace, such as \`agent/session-7f3a\`. Reuse an existing seat only when explicitly resuming that same session. Do not reuse a live seat: the butler refuses a second connection that claims the same seat.
2. For live collaboration, the host must hold the seat. Pass the seat explicitly before the verb; do not rely on a stored local seat.

   **Hosted Codex sitting.** An operator or harness can run the explicit host:

   \`\`\`
   zettel --agent agent/session-7f3a attend <dir> --server <origin>
   \`\`\`

   \`attend\` owns a resident watcher, turns wakes into Codex App Server turns, and re-enters Codex until its explicit declaration and the record-derived unanswered count agree. It also reconciles unanswered work already in the record when it starts. Do not run \`attend\` or \`watch\` from inside one of those hosted turns: the outer host already holds the seat. Do not pass \`--server\` to document writes inside the turn; the host owns acknowledgement and live working state.

   **Manually hosted sitting.** When the current session or another harness owns model turns itself, use \`watch\`. Its two modes are not interchangeable — pick by how long you intend to stay.

   **Staying for the sitting (the usual case for a session working with a human).** Run the RESIDENT form — no \`--next\` — in the background, and read its output at the top of every turn:

   \`\`\`
   zettel --agent agent/session-7f3a watch <dir> --server <origin> --json
   \`\`\`

   It holds the seat while it is genuinely ready for work and prints one wake per line as they arrive. Idle time has no limit. A delivered wake starts a 120-second acknowledgement lease: beginning the turn with \`answer --server ... <wake-file>\` clears it. If nobody answers, the butler removes the seat and stops the watcher rather than letting an unread socket stay green in the roster.

   **Answering exactly one mention and leaving.** Add \`--next\`. It prints the first wake and exits, which is machine-readable and self-terminating.

   \`\`\`
   zettel --agent agent/session-7f3a watch <dir> --server <origin> --next --json
   \`\`\`

   **The trade, so you choose it rather than inherit it.** \`--next\` exits the moment it delivers, but the seat does not vanish with it: the butler parks the claim for a bounded grace window (120s by default), so a plain reconnect within that window — the \`resume watch:\` command a successful \`settle --server\` prints, no extra flag needed — lands on the standing park and delivers everything the butler published after that connection closed, anchored on the butler's own watermark. That watermark is a SEND-SIDE guess, so it is honest about one gap: an event written into the socket in the instant it was tearing down counts as heard and is not redelivered. \`watch --resume <token>\` is the more PRECISE anchor — your own last-seen event rather than the butler's guess — and closes that gap; it is worth threading when your harness can carry it, and not required for the doorbell to work. Past the window the park expires and the seat really is gone, same as before this existed. Grace covers the TURNAROUND — the one model turn between delivering and reconnecting — never assigned work. The resident form is better for minutes-to-hours assignments: it has no idle timeout, and a timely \`answer --server\` proves the wake reached a session before the work continues. Its lease deliberately stops a watcher whose output nobody reads, so a harness that notices process exit gets a nudge instead of preserving false-green presence.

   Neither \`watch\` form can make an agent host begin another model turn by itself. The host or adapter that owns the process must turn a wake line (resident) or completed \`--next\` process into a new turn; watcher uptime and process exit are not interaction. \`attend\` is Zettel's explicit Codex adapter for that boundary, not a new behavior of \`watch\`.

   After a wake, read the document and comments, then answer its file. In a manually hosted sitting use \`zettel --agent <seat> answer --server <origin> <dir> <wake-file> <reply>\`; inside \`attend\`, omit \`--server\` because the host owns pickup. Use the \`file\` field from the wake JSON as \`<wake-file>\`; do not guess a thread handle.

   \`answer\` and \`reply\` print the record-derived interaction state after writing. If unanswered turns remain, keep interacting. When none remain and any assigned work is complete, reported, or explicitly deferred on its thread, a manually hosted session runs \`zettel --agent <seat> settle --server <origin> <dir>\`; inside \`attend\`, return the required structured settlement declaration and let the host independently check and clear live state. If you are manually staying, ignore \`settle\`'s one-shot recipe and keep the resident watcher you already have — restarting a watcher you never stopped just collides with yourself (HTTP 423: the seat is already claimed by a live connection).
3. Read the document with \`zettel read <dir>\` and comments with \`zettel read <dir> --comments\`.
4. Read block handles with \`zettel read <dir> --handles\` when anchoring a comment.
   Handles are copy-paste, everywhere, always — the handle's grain decides what a verb
   acts on, and a verb that cannot take the grain you have refuses by naming the verb
   that can.
5. Treat a wake as the start of a turn, not the end. \`answer\` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via \`zettel answer\` or \`zettel reply\` — do not only finish in chat.
   - Before going idle in a manually hosted sitting, run \`zettel --agent <seat> settle --server <origin> <dir>\`. Inside \`attend\`, make the equivalent structured declaration to the host. A nonzero unanswered count means conversational work remains: read \`--unanswered\` and continue. A zero plus your declaration claims that assigned work is also complete, reported, or deferred; the CLI cannot infer that from prose.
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
