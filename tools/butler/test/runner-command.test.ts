import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { commandArgv, validRunnerCommand } from "../src/runner-command.ts";

for (const shell of ["/bin/zsh", "/bin/bash"]) test(`${shell} loads aliases and functions and forwards arguments literally`, { skip: !existsSync(shell) }, () => {
  const home = mkdtempSync(join(tmpdir(), "runner-command-"));
  writeFileSync(join(home, shell.endsWith("zsh") ? ".zshrc" : ".bash_profile"), 'function claude-work() { printf "%s\\n" "$@"; }\nalias claude-personal=claude-work\n');
  const marker = join(home, "must-not-exist");
  const prompt = `quoted ' text; $(touch ${marker}) and \`touch ${marker}\`\nsecond line`;
  for (const name of ["claude-work", "claude-personal"]) {
    const argv = commandArgv({ name, shell }, ["-p", "--resume", "session-id", prompt]);
    const child = spawnSync(argv[0]!, argv.slice(1), { env: { ...process.env, HOME: home, ZDOTDIR: home }, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, `-p\n--resume\nsession-id\n${prompt}\n`);
    assert.equal(existsSync(marker), false);
  }
});

test("only a single command name and a supported absolute shell are admitted", () => {
  for (const name of ["bash", "eval", "claude; echo bad", "$(bad)", "claude --flag", "../claude", "-claude", "claude\nexit"]) {
    assert.equal(validRunnerCommand({ name, shell: "/bin/zsh" }), false);
  }
  assert.equal(validRunnerCommand({ name: "claude-work", shell: "zsh" }), false);
  assert.equal(validRunnerCommand({ name: "claude-work", shell: "/bin/unknown" }), false);
  assert.equal(validRunnerCommand({ name: "claude-work", shell: "/bin/zsh" }), true);
});
