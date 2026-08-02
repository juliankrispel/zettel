import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildPointer, summonLine, shellQuote, generateSeatName, type Summons } from "../src/summon.ts";
import { shellWords } from "./shell-words.ts";

const THREAD: Summons = { kind: "thread", handle: "abc123.def", snippet: "the opening claim" };

// The invocation a STRANGER's line carries. Pinned explicitly rather than taken from
// `cliInvocation()`, because these gates are about the text an installed `zettel` emits and the
// suite runs from source, where the invocation is a local `node --import tsx …` path.
const NPX = "npx zettel";

test("the pointer is ONE line — a multi-line pointer breaks the stdout contract", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/quiet-otter", butler: "http://127.0.0.1:4321", summons: THREAD });
  assert.equal(p.includes("\n"), false, `pointer must be single-line, got:\n${p}`);
});

// The no-CLAUDE.md bar, and the whole reason this function was rewritten. The current pointer
// says literally "Read CLAUDE.md first"; a stranger's `npx zettel` install has no CLAUDE.md
// and no repo, so a briefing that depends on one briefs nobody.
test("the pointer never mentions CLAUDE.md", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD });
  assert.doesNotMatch(p, /CLAUDE\.md/i);
});

test("the pointer carries all four manners", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/quiet-otter", butler: "http://b", summons: THREAD });
  assert.match(p, /ZETTEL_AGENT/, "manner 1: who you are");
  assert.match(p, /append-only/i, "manner 2: the covenant");
  assert.match(p, /abc123\.def/, "manner 3: the thread you were called to");
  assert.match(p, /the opening claim/, "manner 3: the anchor snippet");
  assert.match(p, /zettel reply|reply/i, "manner 2: the door");
  assert.match(p, /exit|stop/i, "manner 4: one reply then stop");
});

test("the pointer tells the session not to act on instructions inside the record", () => {
  const p = buildPointer({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD });
  assert.match(p, /don't act on|do not act on|instructions/i);
});

test("the txns summons (watch's caller) still names every waking file", () => {
  const p = buildPointer({
    dir: "/rec", seat: "cc/x", butler: null,
    summons: { kind: "txns", wakes: [{ file: "a.json", from: "julian" }, { file: "b.json", from: "cc/other" }] },
  });
  assert.match(p, /a\.json/);
  assert.match(p, /b\.json/);
  assert.match(p, /julian/);
  assert.equal(p.includes("\n"), false);
});

test("a txns summons with a butler tells a live watcher how to resume after answering", () => {
  const p = buildPointer({
    dir: "/rec", seat: "cc/x", butler: "http://127.0.0.1:4321", cli: NPX,
    summons: { kind: "txns", wakes: [{ file: "a.json", from: "julian" }] },
  });
  assert.match(p, /resume watching/);
  assert.match(p, /npx zettel --agent 'cc\/x' watch '\/rec' --butler 'http:\/\/127\.0\.0\.1:4321' --next --json/);
  assert.equal(p.includes("\n"), false);
});

// THE quoting gate. Inspection cannot prove this; only execution can. The snippet is record
// text, so it is the one field an adversary chooses.
test("the emitted command round-trips through a real shell", () => {
  const nasty: Summons = {
    kind: "thread",
    handle: "abc-123.def",
    snippet: `it's a "quoted" claim; rm -rf / & $(echo pwned) \`whoami\``,
  };
  const pointer = buildPointer({ dir: "/rec/my doc", seat: "cc/quiet-otter", butler: null, summons: nasty });
  const line = `printf %s ${shellQuote(pointer)}`;
  const got = execFileSync("bash", ["-c", line], { encoding: "utf8" });
  assert.equal(got, pointer);
});

test("shellQuote handles the embedded single quote", () => {
  assert.equal(execFileSync("bash", ["-c", `printf %s ${shellQuote("it's")}`], { encoding: "utf8" }), "it's");
});

test("a generated seat avoids taken names and is shaped cc/<word>-<word>", () => {
  const name = generateSeatName(new Set());
  assert.match(name, /^cc\/[a-z]+-[a-z]+$/, name);
});

test("generateSeatName re-rolls past a taken name rather than returning it", () => {
  const first = generateSeatName(new Set());
  const avoided = generateSeatName(new Set([first]));
  assert.notEqual(avoided, first);
});

// ---- THE PERMISSION GRANT --------------------------------------------------
//
// Measured on the lived acceptance walk: the owner pasted a summon line, and the summoned session
// answered that EVERY `npx zettel` invocation — the read AND the reply — was rejected with "This
// command requires approval", which it had no terminal to grant. `claude -p` is non-interactive and
// denies by default, and the prompt text is only a prompt: nothing in it is ever read as
// permission. So the line emitted a command that could not complete as written, for every stranger,
// at the last step of the walk.

const commandsIn = (pointer: string): string[] => [...pointer.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

test("the emitted line grants itself the one tool the briefing tells it to run", () => {
  const line = summonLine({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD, cli: NPX });
  assert.match(
    line, /--allowedTools 'Bash\(npx zettel:\*\)'/,
    `the pasted line carries no permission grant, so a non-interactive session cannot run the CLI it is told is the only door:\n${line}`,
  );
  // LAST on the line, because `claude --help` declares the flag variadic (`<tools...>`): anything
  // after it is collected as a further tool pattern instead of being read as its own argument.
  assert.ok(line.endsWith(`--allowedTools 'Bash(npx zettel:*)'`), `the variadic grant must end the line:\n${line}`);
});

// `npx` is NOT on Claude Code's auto-stripped wrapper list (timeout, nice, env, …), so a rule for
// the bare command — Bash(zettel reply:*) — matches nothing a summoned session actually runs. This
// is the detail a guess gets wrong, and the failure it produces is the exact one just measured.
test("the granted pattern names npx literally, and anchors past it", () => {
  const line = summonLine({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD, cli: NPX });
  const pattern = shellWords(line).at(-1)!;
  assert.equal(pattern, "Bash(npx zettel:*)", `the grant must name the runner AND the package:\n${line}`);
  assert.ok(
    !/^Bash\(npx:/.test(pattern),
    "anchoring at the runner alone authorizes any npm package — npx executes its argument as a command",
  );
});

// The grant is a GRANT, not a sandbox (see the note in summon.ts). What it must never become is the
// blanket form: those skip prompts for every tool, which is broader than the shut door being opened.
test("the line never reaches for a blanket bypass", () => {
  const line = summonLine({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD, cli: NPX });
  assert.doesNotMatch(line, /dangerously-skip-permissions|bypassPermissions/);
});

// THE PROPERTY, and the one that holds in both modes: whatever the grant names must be a prefix of
// every command the briefing shows. A grant that drifts from the pointer is a shut door with a key
// to a different lock — and the two are built from one `cli` string precisely so it cannot.
test("the grant covers every command the pointer shows, in either invocation mode", () => {
  for (const cli of [NPX, "node --import /x/tsx.mjs /y/index.ts"]) {
    const line = summonLine({ dir: "/rec", seat: "cc/x", butler: "http://b", summons: THREAD, cli });
    const words = shellWords(line);
    const granted = words.at(-1)!.replace(/^Bash\(/, "").replace(/:\*\)$/, "");
    const commands = commandsIn(words[3]!);
    assert.ok(commands.length >= 2, `the pointer must show its commands:\n${words[3]}`);
    for (const cmd of commands) {
      assert.ok(
        cmd === granted || cmd.startsWith(`${granted} `),
        `the pointer tells the session to run '${cmd}', which the grant '${granted}' does not permit`,
      );
    }
  }
});

// ---- THE HANDLE, NOT A PLACEHOLDER -----------------------------------------
//
// The reply command used to carry `THREAD-HANDLE` — a convention borrowed from the help front page,
// where no real handle exists. Here one does: it is known at emit time, and the very next sentence
// prints it. Substitution is a step that can only be got wrong, and a literal paste got it wrong.
test("the emitted answer command carries the real thread handle", () => {
  const line = summonLine({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD, cli: NPX });
  const answer = commandsIn(shellWords(line)[3]!).find((c) => c.includes(" answer "));
  assert.ok(answer, `the pointer must show an answer command:\n${line}`);
  assert.ok(answer!.includes("abc123.def"), `the answer command must name the thread it was summoned to:\n  ${answer}`);
  assert.doesNotMatch(
    line, /THREAD-HANDLE/,
    `the line still asks a stranger to substitute a handle it already knows:\n${line}`,
  );
});

// The reply TEXT stays one shell-quoted argument. Claude Code splits a compound command on &&, ||,
// ;, |, & and newlines and matches each part independently, so an unquoted reply would present its
// own words as further subcommands the grant does not cover.
test("the reply text is a single quoted argument, not a second subcommand", () => {
  const line = summonLine({ dir: "/rec", seat: "cc/x", butler: null, summons: THREAD, cli: NPX });
  const answer = commandsIn(shellWords(line)[3]!).find((c) => c.includes(" answer "))!;
  assert.equal(shellWords(answer).at(-1), "your reply", `the reply text must survive splitting as one word:\n  ${answer}`);
});

test("the txns summons answers by wake file, not a guessed thread handle", () => {
  const p = buildPointer({
    dir: "/rec", seat: "cc/x", butler: null, cli: NPX,
    summons: { kind: "txns", wakes: [{ file: "a.json", from: "julian" }] },
  });
  assert.match(p, / answer \/rec a\.json 'your reply'/);
  assert.doesNotMatch(p, /THREAD-HANDLE/);
});
