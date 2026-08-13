import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// THE RULE, AS AN ABSENCE.
//
// A test owns only the servers it spawned, and the harness never signals a pid it did not
// spawn. Until 2026-08-13 two fixtures broke it the same way: `lsof -tiTCP:<port>` piped into
// `process.kill(pid, "SIGKILL")`, to reclaim a fixed port a previous run might have left held.
//
// That works only while the port belongs to nobody else. `zettel serve` gives one long-lived
// server the default port, so the same line reclaims the person's live editing session --
// their open document, their unsaved attention -- and reports nothing. A port cannot tell you
// whose process is behind it, so no amount of care at the call site makes the lookup safe.
//
// The replacement is identity: spawn `detached` (the child heads its own process group) and
// signal the negative pid, which reaches everything that child fathered and nothing else.
//
// This gate exists because the deleted helper was CONVENIENT. It solved a real problem -- an
// orphaned butler holding a port and wedging every later run -- and the next person to meet
// that problem will reach for the same tool. Absence refuses; it never substitutes: there is
// no safe-looking wrapper to reintroduce, because the lookup itself is the defect.

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS = join(HERE, "..", "..");

/** Every harness source under tools/ -- test suites and browser e2e alike. */
const harnessFiles = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // an unreadable directory is not a finding
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
        walk(full);
      } else if (/\.(test|e2e)\.ts$/.test(e.name) || (dir.endsWith("e2e") && e.name.endsWith(".ts"))) {
        out.push(full);
      }
    }
  };
  walk(TOOLS);
  return out;
};

// Asking the OS which process holds a port. `lsof -ti`/`fuser` exist to answer exactly that
// question, and the answer is a pid belonging to whoever happens to be listening.
const PORT_TO_PID = /\b(lsof|fuser)\b/;

// Prose is exempt, and deliberately so: the comments explaining WHY this is forbidden -- here,
// and at the two call sites that used to do it -- have to be able to name the thing they ban.
// A line whose first non-space characters open or continue a comment is prose; a line of code
// with a trailing comment is still code, and still read.
//
// This makes the gate a guardrail rather than a sandbox: it catches the next person reaching
// for the obvious tool, not a string assembled to slip past it. That is the threat it has.
const isProse = (line: string): boolean => /^\s*(\/\/|\/\*|\*)/.test(line);

const offendingLines = (src: string): { line: number; text: string }[] =>
  src.split("\n").flatMap((text, i) =>
    !isProse(text) && PORT_TO_PID.test(text) ? [{ line: i + 1, text: text.trim() }] : [],
  );

test("the harness never looks up a pid by the port it holds", () => {
  const files = harnessFiles();

  // PROVE THE FIXTURE BEFORE THE PROPERTY. A walk that matched nothing -- a renamed directory,
  // a changed suffix -- would satisfy the assertion below by finding no offender anywhere,
  // which is the shape of a gate that has quietly stopped looking.
  assert.ok(
    files.length >= 40,
    `the harness scan found only ${files.length} files; it is no longer reading the suites it claims to cover`,
  );
  const named = files.map((f) => relative(TOOLS, f));
  for (const expected of [
    join("zettel-cli", "test", "edit.test.ts"),
    join("zettel-cli", "test", "help-examples.test.ts"),
    join("butler", "test", "idle-exit.test.ts"),
    join("newsprint", "e2e", "harness.ts"),
  ]) {
    assert.ok(named.includes(expected), `${expected} is not in the scan -- the walk is not reaching it`);
  }

  // ...and prove the DETECTOR, not just the walk: a gate that reads every file with a predicate
  // that can never fire is the same decoration one layer down.
  assert.deepEqual(
    offendingLines(['const out = execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"]);'].join("\n")),
    [{ line: 1, text: 'const out = execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"]);' }],
    "the detector does not recognise the exact line this gate exists to keep out",
  );

  const found = files.flatMap((f) => {
    const rel = relative(TOOLS, f);
    if (rel === relative(TOOLS, fileURLToPath(import.meta.url))) return []; // this file names them to forbid them
    return offendingLines(readFileSync(f, "utf8")).map((o) => `${rel}:${o.line}  ${o.text}`);
  });

  assert.deepEqual(
    found, [],
    "A harness file identifies a process by the port it holds. That pid may be the user's live " +
    "`zettel serve` -- their open document -- and killing it is indistinguishable from cleaning " +
    "up after yourself. Own what you spawned instead: spawn `detached` and signal the negative " +
    "pid, which reaches that child's whole tree and nothing else.\n" + found.join("\n"),
  );
});
