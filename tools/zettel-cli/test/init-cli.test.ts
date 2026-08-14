import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Absolute paths to the entry script and the tsx loader (same pattern as cli.test.ts), so both
// resolve correctly regardless of the invoking process's cwd — `pnpm test` runs from
// tools/zettel-cli/, but `node --test` from the repo root runs from the repo root, and a
// relative "tools/zettel-cli/src/index.ts" only resolves from ONE of those.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

test("init refuses with no seat (unset ZETTEL_AGENT, no --agent, no derivable worktree)", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-init-noseat-")), "record.zettel");
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  // cwd is a fresh temp dir with no .git anywhere above it (os.tmpdir() is not inside this
  // repo's worktree), so deriveAgent walks to the filesystem root and returns null — there is
  // truly nothing to derive, unlike the old test which depended on a hardcoded path to the
  // primary checkout existing on this machine.
  const noRepoDir = mkdtempSync(join(tmpdir(), "zettel-init-norepo-"));
  let threw = false;
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
      env: { ...env, XDG_CONFIG_HOME: join(noRepoDir, "xdg") }, stdio: "pipe", cwd: noRepoDir });
  } catch (e) {
    threw = true;
    const msg = (e as { stderr?: Buffer }).stderr?.toString() ?? "";
    // Match the CLI's actual refusal text (index.ts requireAgent), not just a loose /agent|identity/i
    // which would also match an unrelated module-loading failure for the wrong reason.
    assert.match(msg, /no agent identity for a write/);
  }
  assert.strictEqual(threw, true);
  assert.strictEqual(existsSync(dir), false);
});

test("init refuses a dot-name end to end: non-zero exit, reason on stderr", () => {
  // Spawned rather than in-process, unlike every other refusal case in record-dir-name.test.ts and
  // init.test.ts: the spec requires one case that proves the CLI's OWN exit contract (index.ts's
  // main().catch -> process.exit(1)), not just that recordDirName/cmdInit throw. `.` is refused as
  // dot-named regardless of cwd, so no fixture directory needs to exist first.
  const root = mkdtempSync(join(tmpdir(), "zettel-init-refuse-cli-"));
  try {
    let status: number | null = null;
    let stderr = "";
    try {
      execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/cli-test", "init", "."], {
        env: { ...process.env, XDG_CONFIG_HOME: join(root, "xdg") }, stdio: "pipe", cwd: root,
      });
    } catch (e) {
      status = (e as { status: number | null }).status;
      stderr = (e as { stderr?: Buffer }).stderr?.toString() ?? "";
    }
    assert.notStrictEqual(status, 0, `expected a non-zero exit, stderr was:\n${stderr}`);
    assert.match(stderr, /dot-named/);
    assert.strictEqual(existsSync(join(root, "..zettel")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("init succeeds with --agent explicit", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-init-explicit-")), "record.zettel");
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  try {
    // XDG_CONFIG_HOME inside the fixture: `init --agent` now STORES the seat, and it must not
    // land in the developer's real config.
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/cli-test", "init", dir], {
      env: { ...env, XDG_CONFIG_HOME: join(dir, "..", "xdg") }, stdio: "pipe" });
    assert.strictEqual(existsSync(`${dir}/base.json`), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
