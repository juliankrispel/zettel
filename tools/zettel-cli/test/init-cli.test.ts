import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";

const CLI = ["--import", "tsx", "tools/zettel-cli/src/index.ts"];

test("init refuses with no seat (unset ZETTEL_AGENT, no --agent, primary checkout)", () => {
  const dir = `/tmp/zettel-init-noseat-${Math.random().toString(36).slice(2)}`;
  const env = { ...process.env };
  delete env.ZETTEL_AGENT;
  let threw = false;
  try {
    execFileSync("node", [...CLI, "init", dir], { env, stdio: "pipe", cwd: "/Users/juliankrispel/projects/zettel" });
  } catch (e) {
    threw = true;
    const msg = (e as { stderr?: Buffer }).stderr?.toString() ?? "";
    assert.match(msg, /agent|identity/i);
  }
  assert.strictEqual(threw, true);
  assert.strictEqual(existsSync(dir), false);
});

test("init succeeds with --agent explicit", () => {
  const dir = `/tmp/zettel-init-explicit-${Math.random().toString(36).slice(2)}`;
  const env = { ...process.env };
  delete env.ZETTEL_AGENT;
  try {
    execFileSync("node", [...CLI, "--agent", "cc/cli-test", "init", dir], { env, stdio: "pipe" });
    assert.strictEqual(existsSync(`${dir}/base.json`), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
