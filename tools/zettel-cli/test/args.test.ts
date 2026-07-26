import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgent, deriveAgent } from "../src/args.ts";

// A fake linked worktree: `.git` is a FILE (`gitdir: …`), which is what distinguishes a
// worktree from the primary checkout, where `.git` is a directory.
const fakeWorktree = (name: string): string => {
  const root = mkdtempSync(join(tmpdir(), "wt-"));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".git"), "gitdir: /somewhere/.git/worktrees/x\n");
  return dir;
};

const fakePrimary = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "primary-"));
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

test("derives cc/<worktree> and strips the hex session suffix", () => {
  assert.equal(deriveAgent(fakeWorktree("confident-pasteur-d734d6")), "cc/confident-pasteur");
});

test("a short trailing word is NOT mistaken for a hex suffix", () => {
  assert.equal(deriveAgent(fakeWorktree("gloss-review")), "cc/gloss-review");
});

test("a trailing word spelled entirely from a-f is NOT mistaken for a hex suffix", () => {
  // `decade` is 6 letters, all drawn from a-f — exactly the shape the old
  // `/-[0-9a-f]{6,}$/` pattern (no digit requirement) would wrongly strip.
  assert.equal(deriveAgent(fakeWorktree("team-decade")), "cc/team-decade");
});

test("derives from a nested cwd inside the worktree", () => {
  const wt = fakeWorktree("amazing-chatterjee-abc123");
  const nested = join(wt, "tools", "zettel-cli");
  mkdirSync(nested, { recursive: true });
  assert.equal(deriveAgent(nested), "cc/amazing-chatterjee");
});

test("the primary checkout derives nothing", () => {
  assert.equal(deriveAgent(fakePrimary()), null, "cc/zettel names nothing; refuse instead");
});

test("outside any repo, derives nothing", () => {
  assert.equal(deriveAgent(mkdtempSync(join(tmpdir(), "bare-"))), null);
});

test("--agent wins over everything", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  assert.equal(readAgent(["--agent", "advisor/cli", "read"], wt).agent, "advisor/cli");
  assert.deepEqual(readAgent(["--agent", "advisor/cli", "read"], wt).rest, ["read"]);
});

test("--agent=<id> form is accepted and does not disturb positional order", () => {
  const r = readAgent(["comment", "--agent=cc/x", "DIR", "handle"], fakePrimary());
  assert.equal(r.agent, "cc/x");
  assert.deepEqual(r.rest, ["comment", "DIR", "handle"]);
});

test("ZETTEL_AGENT beats derivation, loses to --agent", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  const prev = process.env["ZETTEL_AGENT"];
  process.env["ZETTEL_AGENT"] = "cc/from-env";
  try {
    assert.equal(readAgent(["read"], wt).agent, "cc/from-env");
    assert.equal(readAgent(["--agent", "cc/flag", "read"], wt).agent, "cc/flag");
  } finally {
    if (prev === undefined) delete process.env["ZETTEL_AGENT"];
    else process.env["ZETTEL_AGENT"] = prev;
  }
});

test("no flag, no env, primary checkout => null (the refusal case)", () => {
  const prev = process.env["ZETTEL_AGENT"];
  delete process.env["ZETTEL_AGENT"];
  try {
    assert.equal(readAgent(["reply"], fakePrimary()).agent, null);
  } finally {
    if (prev !== undefined) process.env["ZETTEL_AGENT"] = prev;
  }
});
