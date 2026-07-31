import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// HELP IS A REQUEST, NOT AN ARGUMENT THAT HAPPENS TO SPELL ONE.
//
// The top level used to scan ALL of process.argv for an element equal to `--help` or `-h`. So a
// script running
//
//     while read -r line; do zettel append "$rec" "$line"; done < notes.md
//
// hits a line that is exactly `-h`, prints a help page, exits 0 -- and the append never happens.
// The caller sees success. In an append-only record a write that silently did not happen is the
// worst outcome available: the only repair is noticing, and nothing said anything was wrong.
//
// The same boundary governs the flag/positional split. `rest.filter(a => !a.startsWith("--"))`
// deletes any `--`-shaped token from a verb's positional arguments, so a `--help` arriving as
// its own word inside prose (an unquoted shell variable, an editor's word-split) was dropped
// from the appended text and the write reported success with a word missing. Same class, same
// boundary: everything after the record directory is the verb's own argument, and the top level
// does not reinterpret it.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// cwd is a fresh temp dir with no `.git` above it, so `deriveAgent` genuinely returns null and
// the explicit --agent below is the only identity in play.
const fixture = (): { home: string; rec: string } => {
  const home = mkdtempSync(join(tmpdir(), "zettel-helpcontent-"));
  return { home, rec: join(home, "r.zettel") };
};

const cli = (args: string[], cwd: string): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    // Config isolation follows the fixture: no test may reach the real ~/.config/zettel.
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg") },
    stdio: ["ignore", "pipe", "pipe"],
  });

const seeded = (): { home: string; rec: string } => {
  const f = fixture();
  cli(["init", f.rec, "--agent", "cc/content-test"], f.home);
  return f;
};

const appendsVerbatim = (words: string[], expected: string): void => {
  const { home, rec } = seeded();
  try {
    // Options PRECEDE the text now: everything after <dir> is content, verbatim.
    const out = cli(["--agent", "cc/content-test", "append", rec, ...words], home);
    assert.match(out, /^appended /m, `append must report a write, got: ${out}`);
    assert.doesNotMatch(out, /QUICK START/, "the front page must not appear on a write");
    assert.doesNotMatch(out, /^usage: /m, "a usage page must not appear on a write");

    const reading = cli(["read", rec], home);
    assert.ok(
      reading.split("\n").includes(expected),
      `the record must contain the line verbatim.\nwanted: ${JSON.stringify(expected)}\ngot:\n${reading}`,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

// A whole line that IS the help spelling. This is the one measured in the failure story above.
test('append writes the literal text "-h" instead of printing help', () => {
  appendsVerbatim(["-h"], "-h");
});

test('append writes the literal text "--help" instead of printing help', () => {
  appendsVerbatim(["--help"], "--help");
});

// The word-split form: prose whose SEVENTH word is `--help`. Reaches the flag/positional filter
// as well as the help scan, so it pins both halves of the boundary at once.
test("append keeps a --help that arrives as one word inside prose", () => {
  appendsVerbatim(
    ["the", "answer", "is", "in", "the", "output", "of", "--help", "somewhere"],
    "the answer is in the output of --help somewhere",
  );
});

// The paired POSITIVE: narrowing where help is honoured must not stop help from being honoured
// where it is actually asked for. Without this, "fix it" and "delete the feature" pass the same
// tests.
test("help is still honoured in the verb and directory slots", () => {
  const { home } = fixture();
  try {
    assert.match(cli(["--help"], home), /QUICK START/);
    assert.match(cli(["-h"], home), /QUICK START/);
    assert.match(cli(["append", "--help"], home), /usage: zettel append/);
    assert.match(cli(["append", "-h"], home), /usage: zettel append/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
