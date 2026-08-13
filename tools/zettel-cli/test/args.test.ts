import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgent, deriveAgent, readOption } from "../src/args.ts";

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

test("derives cc/<worktree> VERBATIM — no suffix stripping", () => {
  // Julian's decision (see args.ts's doc comment): strip nothing. A stripped name is a
  // regex's guess about what a human meant; only an explicit --agent/ZETTEL_AGENT is a
  // decision a person made, and only that belongs in unrepairable attribution.
  assert.equal(deriveAgent(fakeWorktree("confident-pasteur-d734d6")), "cc/confident-pasteur-d734d6");
});

test("a short trailing word passes through untouched", () => {
  assert.equal(deriveAgent(fakeWorktree("gloss-review")), "cc/gloss-review");
});

test("a trailing word spelled entirely from a-f passes through untouched (regression)", () => {
  // `decade` is 6 letters, all drawn from a-f — exactly the shape a hex-suffix-stripping
  // regex (with or without a digit requirement) has twice wrongly mangled. With no
  // stripping at all, this case needs no special casing to get right.
  assert.equal(deriveAgent(fakeWorktree("team-decade")), "cc/team-decade");
});

test("derives from a nested cwd inside the worktree", () => {
  const wt = fakeWorktree("amazing-chatterjee-abc123");
  const nested = join(wt, "tools", "zettel-cli");
  mkdirSync(nested, { recursive: true });
  assert.equal(deriveAgent(nested), "cc/amazing-chatterjee-abc123");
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

// FIX 1 (critical): `??` only falls through on null/undefined, so an empty or
// whitespace-only value used to be returned as a "valid" identity — one that then fails to
// round-trip through the txn filename grammar. A blank value must be treated as absent at
// every step of the chain, same as if the flag/env had never been set.
test("--agent \"\" is blank, not a valid identity — falls through to derivation", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  assert.equal(readAgent(["--agent", "", "reply"], wt).agent, "cc/confident-pasteur-d734d6");
});

test("--agent \"   \" (whitespace-only) is also blank — falls through to derivation", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  assert.equal(readAgent(["--agent", "   ", "reply"], wt).agent, "cc/confident-pasteur-d734d6");
});

test("--agent \"\" with nothing to fall through to => null (the refusal case)", () => {
  const prev = process.env["ZETTEL_AGENT"];
  delete process.env["ZETTEL_AGENT"];
  try {
    assert.equal(readAgent(["--agent", "", "reply"], fakePrimary()).agent, null);
  } finally {
    if (prev !== undefined) process.env["ZETTEL_AGENT"] = prev;
  }
});

test("ZETTEL_AGENT=\"\" is blank — falls through to derivation, not treated as set", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  const prev = process.env["ZETTEL_AGENT"];
  process.env["ZETTEL_AGENT"] = "";
  try {
    assert.equal(readAgent(["reply"], wt).agent, "cc/confident-pasteur-d734d6");
  } finally {
    if (prev === undefined) delete process.env["ZETTEL_AGENT"];
    else process.env["ZETTEL_AGENT"] = prev;
  }
});

// ---- readOption: an option's VALUE is not a positional ---------------------
//
// Row 19's pre-flight finding. index.ts used to locate the server option by index and read the next
// element WITHOUT removing either, which was invisible while only `watch` took the option
// (`watch` reads no positionals) and became a record-corrupting bug the moment `reply` did:
// the URL was appended to the reply markdown and written into the doc.

test("readOption removes both the flag and its value from argv", () => {
  const { value, rest } = readOption(["reply", "dir", "thread", "hello", "--server", "http://x"], "server");
  assert.equal(value, "http://x");
  assert.deepEqual(rest, ["reply", "dir", "thread", "hello"], "the url must not survive as a positional");
});

test("readOption accepts the --name=value form", () => {
  const { value, rest } = readOption(["reply", "--server=http://x", "dir"], "server");
  assert.equal(value, "http://x");
  assert.deepEqual(rest, ["reply", "dir"]);
});

test("readOption returns null when the option is absent, leaving argv untouched", () => {
  const { value, rest } = readOption(["reply", "dir", "thread"], "server");
  assert.equal(value, null);
  assert.deepEqual(rest, ["reply", "dir", "thread"]);
});

test("a trailing --name with no value keeps the previous value rather than clobbering it", () => {
  const { value, rest } = readOption(["--server", "http://x", "reply", "--server"], "server");
  assert.equal(value, "http://x");
  assert.deepEqual(rest, ["reply"]);
});

test("last occurrence wins", () => {
  assert.equal(readOption(["--server", "http://a", "--server=http://b"], "server").value, "http://b");
});

test("readOption leaves OTHER flags alone — one extractor per option, not a general parser", () => {
  const { value, rest } = readOption(["watch", "dir", "--server", "http://x", "--comments", "--authors"], "server");
  assert.equal(value, "http://x");
  assert.deepEqual(rest, ["watch", "dir", "--comments", "--authors"]);
});
