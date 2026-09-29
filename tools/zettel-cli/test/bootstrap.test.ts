import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOTSTRAP_START, BOOTSTRAP_END } from "../src/bootstrap.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const gitRepo = (): string => {
  const d = mkdtempSync(join(tmpdir(), "zettel-bootstrap-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: d, stdio: "pipe" });
  return d;
};

const run = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    env: { ...process.env, ZETTEL_AGENT: "julian", CODEX_HOME: join(cwd, "codex-home"), XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

test("bootstrap --repo writes the shared zettel agent instructions into AGENTS.md", () => {
  const repo = gitRepo();
  const r = run(["bootstrap", "--repo"], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const agents = readFileSync(join(repo, "AGENTS.md"), "utf8");
  assert.match(agents, /Working With Zettel Documents/);
  assert.match(agents, /zettel read <dir> --comments/);
  assert.match(agents, /names this exact agent for the person you work with, not the human collaborator/);
  assert.match(agents, /cc\/release-notes/);
  assert.doesNotMatch(agents, /agent\/session-7f3a/, "the random-suffix example taught the willy-nilly seat");
  assert.match(agents, /ask the person to confirm the name before your first write/);
  assert.match(agents, /Reuse the same seat in later sessions for the same purpose/);
  assert.match(agents, /An agent never writes as the person: the person's seat belongs to the browser/);
  assert.match(agents, /refuses a second connection that claims the same seat/);
  assert.match(agents, /one lifecycle, and you own it: you hold your own seat/);
  assert.match(agents, /Do not start, restart or monitor the server from a document turn/);
  assert.doesNotMatch(agents, /\b(?:watch|attend)\b/, "model instructions must carry no lifecycle vocabulary or command");
  assert.match(agents, /Treat a wake as the start of a turn/);
  assert.match(agents, /Always report progress, blockers, and completion back on the same wake thread/);
  assert.match(agents, /model-facing turn vocabulary to read, write, answer, and resolve/);
  assert.doesNotMatch(agents, /structured (?:settlement|completion) declaration/);
  assert.match(agents, /Do not run `zettel edit`/);

  const again = run(["bootstrap", "--repo"], repo);
  assert.equal(again.status, 0, `${again.stdout}${again.stderr}`);
  const after = readFileSync(join(repo, "AGENTS.md"), "utf8");
  assert.equal(after.match(new RegExp(BOOTSTRAP_START, "g"))?.length, 1, "rerunning bootstrap must update, not duplicate");
});

test("bootstrap --claude creates a bridge only when CLAUDE.md does not already exist", () => {
  const repo = gitRepo();
  assert.equal(run(["bootstrap", "--claude"], repo).status, 0);
  assert.equal(readFileSync(join(repo, "CLAUDE.md"), "utf8"), "# CLAUDE.md\n\n@AGENTS.md\n");

  const existing = gitRepo();
  writeFileSync(join(existing, "CLAUDE.md"), "# Existing\n");
  const r = run(["bootstrap", "--claude"], existing);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /updated .*CLAUDE\.md/);
  assert.equal(readFileSync(join(existing, "CLAUDE.md"), "utf8"), "# Existing\n\n@AGENTS.md\n");
});

test("bootstrap --user writes Codex user instructions under CODEX_HOME", () => {
  const repo = gitRepo();
  const r = run(["bootstrap", "--user"], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const userAgents = join(repo, "codex-home", "AGENTS.md");
  assert.ok(existsSync(userAgents), "bootstrap --user must write CODEX_HOME/AGENTS.md");
  assert.match(readFileSync(userAgents, "utf8"), /Working With Zettel Documents/);
});

test("bootstrap with no flags uses repo plus Claude bridge in a non-interactive shell", () => {
  const repo = gitRepo();
  const r = run(["bootstrap"], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(readFileSync(join(repo, "AGENTS.md"), "utf8"), /Working With Zettel Documents/);
  assert.match(readFileSync(join(repo, "CLAUDE.md"), "utf8"), /@AGENTS\.md/);
  assert.equal(existsSync(join(repo, "codex-home", "AGENTS.md")), false);
});

test("document collaboration verbs warn in an unbootstrapped repo, and stop warning after bootstrap", () => {
  const repo = gitRepo();
  const rec = join(repo, "r.zettel");
  assert.equal(run(["init", rec, "--agent", "julian"], repo).status, 0);

  const before = run(["read", rec], repo);
  assert.equal(before.status, 0, `${before.stdout}${before.stderr}`);
  assert.match(before.stderr, /no zettel agent instructions/);
  assert.match(before.stderr, /zettel bootstrap --repo/);

  assert.equal(run(["bootstrap", "--repo"], repo).status, 0);
  const after = run(["read", rec], repo);
  assert.equal(after.status, 0, `${after.stdout}${after.stderr}`);
  assert.doesNotMatch(after.stderr, /no zettel agent instructions/);
});

test("bootstrap --check reports setup state without writing", () => {
  const repo = gitRepo();
  const r = run(["bootstrap", "--check"], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /repo instructions: missing/);
  assert.equal(existsSync(join(repo, "AGENTS.md")), false);
});

// Refreshing the block REPLACES it, and the paragraph break after the end marker belongs to the
// text that follows -- not to the block. Losing it welds an unrelated section onto the marker,
// so a file that has been bootstrapped twice reads differently from one bootstrapped once. The
// separation had to survive an upsert, and it did not.
test("refreshing the block keeps the blank line between the end marker and what follows", () => {
  const repo = gitRepo();
  writeFileSync(
    join(repo, "AGENTS.md"),
    `# Agent Instructions\n\n${BOOTSTRAP_START}\nstale instructions\n${BOOTSTRAP_END}\n\n## House Rules\n\nStage paths explicitly.\n`,
  );

  assert.equal(run(["bootstrap", "--repo"], repo).status, 0);

  const after = readFileSync(join(repo, "AGENTS.md"), "utf8");
  assert.ok(!after.includes("stale instructions"), "the stale block must be replaced");
  assert.ok(
    after.includes(`${BOOTSTRAP_END}\n\n## House Rules`),
    `the end marker must stay separated from the next section by a blank line, got:\n${after.slice(after.indexOf(BOOTSTRAP_END))}`,
  );
});

test("bootstrap does not rewrite the canonical instructions this repository carries", () => {
  // Row 53. `upsertBlock` SPLICES between the markers, and this repository's own AGENTS.md
  // carries them (the file the CLI's contributors read). So a template that has drifted from
  // the canonical block does not merely ship stale advice to consumers — the next `bootstrap
  // --repo` run inside Zettel itself OVERWRITES the canonical text with the stale text.
  // Pinning it here makes the template and AGENTS.md one source in the only way that matters:
  // they cannot disagree without something going red.
  const canonical = readFileSync(join(CLI_DIR, "..", "..", "AGENTS.md"), "utf8");
  const repo = gitRepo();
  writeFileSync(join(repo, "AGENTS.md"), canonical);

  const result = run(["bootstrap", "--repo"], repo);
  assert.equal(result.status, 0, result.stderr);

  assert.equal(
    readFileSync(join(repo, "AGENTS.md"), "utf8"),
    canonical,
    "the shipped template has drifted from AGENTS.md — bootstrap would overwrite the canonical block",
  );
});

/** A repo bootstrapped at some older version: the markers are there, the text between them is not ours. */
const repoWithStaleBlock = (): string => {
  const repo = gitRepo();
  assert.equal(run(["bootstrap", "--repo"], repo).status, 0);
  const agents = readFileSync(join(repo, "AGENTS.md"), "utf8");
  const stale = agents.replace(
    "2. Live collaboration has one lifecycle, and you own it:",
    "2. For live collaboration, start in foreground watch mode and pass --butler <url>:",
  );
  assert.notEqual(stale, agents, "the fixture must actually change the block");
  writeFileSync(join(repo, "AGENTS.md"), stale);
  return repo;
};

test("instructions that have drifted from this build are named as out of date", () => {
  // Row 56. The nag already existed for MISSING instructions; a block that is present but stale
  // passed silently, which is how a consumer repo went on teaching `--butler` after 0.8.0 removed
  // it, and how Terradon went on teaching one-shot `watch` for a whole sitting.
  const repo = repoWithStaleBlock();
  const rec = join(repo, "r.zettel");
  assert.equal(run(["init", rec, "--agent", "julian"], repo).status, 0);

  const r = run(["read", rec], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /out of date/);
  assert.match(r.stderr, /zettel bootstrap --repo/);
  // Without this the suggestion reads as "this will eat my file", and the safe-looking move is to
  // ignore it — which is the failure the warning exists to prevent. Both halves are asserted: the
  // SCOPE of the rewrite, and the promise about everything outside it. Asserting only the first
  // left the second unguarded, and a mutation deleting it stayed green.
  assert.match(r.stderr, /between the zettel:agent-instructions markers/);
  assert.match(r.stderr, /the rest of the file is left alone/);
  assert.doesNotMatch(r.stderr, /no zettel agent instructions/, "present-but-stale is not missing");
});

test("instructions that match this build say nothing at all", () => {
  const repo = gitRepo();
  const rec = join(repo, "r.zettel");
  assert.equal(run(["init", rec, "--agent", "julian"], repo).status, 0);
  assert.equal(run(["bootstrap", "--repo"], repo).status, 0);

  const r = run(["read", rec], repo);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stderr, /out of date/);
  assert.doesNotMatch(r.stderr, /no zettel agent instructions/);
});

test("bootstrap --check distinguishes stale instructions from current ones", () => {
  const stale = run(["bootstrap", "--check"], repoWithStaleBlock());
  assert.equal(stale.status, 0, stale.stderr);
  assert.match(stale.stdout, /repo instructions: stale/);

  const fresh = gitRepo();
  assert.equal(run(["bootstrap", "--repo"], fresh).status, 0);
  const current = run(["bootstrap", "--check"], fresh);
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /repo instructions: current/);
});

test("re-running bootstrap on drifted instructions makes them current again", () => {
  const repo = repoWithStaleBlock();
  assert.equal(run(["bootstrap", "--repo"], repo).status, 0);
  assert.match(run(["bootstrap", "--check"], repo).stdout, /repo instructions: current/);
});
