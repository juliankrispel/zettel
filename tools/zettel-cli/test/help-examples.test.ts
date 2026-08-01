import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";
import { serializePositionId } from "@zettel/model";
import { VERBS, FRONT_PAGE, EXAMPLE_PLACEHOLDERS } from "../src/help.ts";
import { cliInvocation } from "../src/paths.ts";
import { readDir } from "../src/doc-io.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { shellWords } from "./shell-words.ts";

// THE EXAMPLE GATE. `zettel --help` is the protocol's front page — the thing a cold agent
// operates from with no CLAUDE.md — so a wrong copyable example on it is a first-order defect, the
// same class as a wrong op in the record. The pin: EVERY command-shaped example in help output is
// executed here, against a real record, and must exit 0 or produce the refusal help documents.
//
// It is not hypothetical. The front page drifted FOUR times in this slice, each caught by a human
// reading rather than by a gate: a `.seat` file the tool had stopped writing; `--` advice that was
// false after the parser changed; a `comment` rule STRICTER than the parser (a safe subset, which
// is why three readings let it through — nobody obeying it gets burned, so nothing pushes back);
// and an `init` claim that a seat is always remembered. And the examples themselves were worse
// than the prose: `zettel comment thesis.zettel julian.12 …` had the handle's two components
// INVERTED (a real handle is `<counter>.<base64url-agent>`), so the front page's one comment
// example could not work in any record, ever.
//
// PARAMETERISED OVER `VERBS`, deliberately: a hand-written list of examples to check is the same
// drift this gate exists to stop, one level up. A new verb is executed the day its help is written.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// The fixture's seat. `julian` rather than a `cc/` name so `reply`'s example — which mentions
// @julian — exercises the minting path it advertises rather than quietly landing as literal text.
const SEAT = "julian";

// XDG_CONFIG_HOME points INSIDE the fixture: `zettel seat` and `zettel init` both write to the
// per-user seats file, and a test that writes into the developer's real ~/.config is a test that
// changes the machine it runs on.
const ROOT = mkdtempSync(join(tmpdir(), "zettel-help-examples-"));
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ROOT, stdio: "pipe" });
const ENV = {
  ...process.env,
  ZETTEL_AGENT: SEAT,
  XDG_CONFIG_HOME: join(ROOT, "config"),
  // Belt and braces with `edit`'s own --no-browser below: `edit.ts` acts on either, and a run
  // that forgets both opens a real browser tab on whatever machine runs the suite. That has
  // already happened once here, against a live Chrome, from an unattended run.
  ZETTEL_NO_BROWSER: "1",
};

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

// ---- the fixture -----------------------------------------------------------
//
// A REAL record, built with the real verbs, because the examples have to be genuinely runnable
// against it. Note the append: a freshly-init'd record's only block is deliberately EMPTY, and
// `zettel comment` refuses to comment an empty block — so a fixture that stopped at `init` would
// make the comment example fail for a reason that has nothing to do with the example.

interface Block { readonly handle: string; readonly text: string }

// Handles are DISCOVERED, never hardcoded: they are minted by the record's own writes, and the
// counter depends on what was written before. Hardcoding one is the same mistake as putting one
// in the help text.
const blocksOf = (dir: string): Block[] => {
  const { baseJson, txns } = readDir(dir);
  const runs = [...loadDoc(baseJson, txns).store.runs()].filter((r) => !r.deleted);
  const out: Block[] = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind !== "marker") continue;
    let text = "";
    for (let j = i + 1; j < runs.length; j++) {
      const rr = runs[j]!;
      if (rr.kind === "marker") break;
      text += rr.kind === "text" ? rr.text : "￼";
    }
    out.push({ handle: serializePositionId(r.id), text });
  }
  return out;
};

const RECORD = join(ROOT, "thesis.zettel");
let BLOCK = "";
const built = (() => {
  zettel(["init", RECORD]);
  zettel(["append", RECORD, "The argument begins **here**."]);
  // Stores the seat in the per-user config file `seat`'s prose names. The fixture runs this
  // because the last gate in this file checks every path help names against the files the tool
  // actually wrote — and a seat resolved from ZETTEL_AGENT, as this fixture's is, is deliberately
  // NOT persisted, so nothing else here would ever create it. Harmless to the other examples: a
  // stored seat is the last link in the chain, and ZETTEL_AGENT outranks it.
  zettel(["seat", RECORD, SEAT]);
  const block = blocksOf(RECORD).find((b) => b.text.length > 0);
  assert.ok(block, "fixture: the appended block must be non-empty");
  BLOCK = block!.handle;
  return true;
})();
assert.ok(built);

// One FRESH thread per example that needs one. `resolve` and `retract` mutate the thread they
// name, so sharing a single thread would make the gate order-dependent — a green run and a red
// run separated only by which example went first.
const freshThread = (label: string): string => {
  const out = zettel(["comment", RECORD, BLOCK, `seed for the ${label} example`]);
  const m = out.match(/thread (\S+)/);
  assert.ok(m, `fixture: comment must print the new thread handle, got: ${out}`);
  return m![1]!;
};

// ---- the substitution seam -------------------------------------------------
//
// An example carries exactly two kinds of token the gate must replace: the record's name, whose
// spelling is fixed by a gate in help.test.ts, and a handle placeholder from EXAMPLE_PLACEHOLDERS.
// Everything else is executed byte-for-byte as a reader would paste it.
const substitute = (argv: readonly string[], ctx: { dir: string; thread: () => string }): string[] => {
  let thread: string | null = null;
  return argv.map((tok) => {
    if (tok === "thesis.zettel") return ctx.dir;
    if (tok === "BLOCK-HANDLE") return BLOCK;
    if (tok === "THREAD-HANDLE") return (thread ??= ctx.thread());
    return tok;
  });
};

// A placeholder with no substitution above would silently execute as the literal string and the
// verb would refuse — a green-looking gate that never ran the example. Fail loudly instead.
test("the gate substitutes every placeholder the vocabulary declares", () => {
  const substituted = substitute([...EXAMPLE_PLACEHOLDERS], { dir: "d", thread: () => "T" });
  for (let i = 0; i < EXAMPLE_PLACEHOLDERS.length; i++) {
    assert.notEqual(
      substituted[i], EXAMPLE_PLACEHOLDERS[i],
      `${EXAMPLE_PLACEHOLDERS[i]} has no substitution in help-examples.test.ts — the example carrying it would run with the literal placeholder`,
    );
  }
});

// ---- long-running verbs ----------------------------------------------------

const isListening = (port: number): Promise<boolean> =>
  new Promise((res) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.once("connect", () => { sock.destroy(); res(true); });
    sock.once("error", () => res(false));
  });

// Kill whatever still holds a port, by asking the OS who has it. Used only as the reclaim after a
// failed stop — never as the stop itself, which is the behaviour under test.
const freePort = (port: number): void => {
  try {
    const out = execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
    for (const pid of out.split(/\s+/).filter(Boolean)) {
      try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    }
  } catch { /* lsof exits non-zero when nothing is listening — nothing to free */ }
};

const waitFor = async <T>(probe: () => T | null | Promise<T | null>, ms: number): Promise<T | null> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got !== null) return got;
    if (Date.now() >= deadline) return null;
    await delay(100);
  }
};

// Both long-running verbs are spawned the same way: stdout+stderr piped into one buffer (butler
// and newsprint are spawned with stdio:"inherit" by `zettel edit`, so their output arrives on
// THIS process's pipes), and SIGINT at the end.
const spawnVerb = (args: string[]): { child: ChildProcess; out: () => string; exited: Promise<void> } => {
  const child = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
  const exited = new Promise<void>((res) => child.on("exit", () => res()));
  return { child, out: () => buf, exited };
};

// `zettel edit` is the hardest example to gate and the one most worth gating: it spawns two
// servers and opens a browser, which is exactly why it would otherwise be exempted and exactly
// why it would then be free to rot. It is NOT exempted. The example runs with the three options
// its own usage line documents — `--no-browser` (so no tab opens) and `--port 0 --butler-port 0`
// (so the run cannot collide with a `zettel edit` already on 4321/5174, and needs no free-port
// dance). Those are additions to the example string, and the only ones: the verb, the record and
// everything else are the reader's line. What is asserted is the claim the prose makes — both
// servers come up, and Ctrl+C stops both.
test("example: zettel edit brings up butler + surface, and SIGINT stops both", async () => {
  const argv = substitute(shellWords(VERBS["edit"]!.example).slice(1), { dir: RECORD, thread: () => "" });
  const { child, out, exited } = spawnVerb([...argv, "--no-browser", "--port", "0", "--butler-port", "0"]);
  let ports: number[] = [];
  try {
    // Both servers print their BOUND port (the ephemeral one the OS chose), which is the only
    // way to learn it: the parent prints the requested `:0`.
    const found = await waitFor(() => {
      const p = [...out().matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)].map((m) => Number(m[1]));
      return p.length >= 2 ? p : null;
    }, 60_000);
    assert.ok(found, `edit did not report two bound servers within 60s. Output:\n${out()}`);
    ports = found!;
    for (const p of ports) assert.equal(await isListening(p), true, `nothing is listening on ${p}\n${out()}`);
  } finally {
    child.kill("SIGINT");
    await Promise.race([exited, delay(10_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  const freed = await waitFor(async () => {
    for (const p of ports) if (await isListening(p)) return null;
    return true;
  }, 10_000);
  // RECLAIM BEFORE ASSERTING. `zettel edit`'s children are spawned with stdio:"inherit", so they
  // hold THIS test's pipes open: if SIGINT ever stops reaching one of them, SIGKILLing the parent
  // orphans a server that keeps both the port and the pipe alive, and the suite hangs instead of
  // failing. Measured, by mutating edit.ts's kill() to skip the surface — the run had to be
  // interrupted at two minutes. A gate whose failure mode is a wedged machine is not a gate.
  for (const p of ports) freePort(p);
  if (child.stdout) child.stdout.destroy();
  if (child.stderr) child.stderr.destroy();
  assert.ok(freed, `SIGINT left a server listening on ${ports.join(", ")} — 'Ctrl+C stops both' is false`);
});

// `zettel watch` never exits on its own — it holds the process open on the feed, by design (the
// doorbell). "Exit 0" is therefore the wrong question, and skipping it is the wrong answer: the
// question it CAN be asked is the one its example implies — does this command start watching this
// record. So the gate runs the example verbatim (including its `--butler http://127.0.0.1:4321`,
// which contacts nothing: the roster is fetched only when a mention arrives, and this gate
// delivers none), waits for the line watch prints when the feed is live, and interrupts it.
test("example: zettel watch starts watching the record, then stops on SIGINT", async () => {
  const argv = substitute(shellWords(VERBS["watch"]!.example).slice(1), { dir: RECORD, thread: () => "" });
  const { child, out, exited } = spawnVerb(argv);
  try {
    const up = await waitFor(() => (/watching .*txns/.test(out()) ? true : null), 60_000);
    assert.ok(up, `watch never reported that it was watching. Output:\n${out()}`);
    assert.equal(child.exitCode, null, `watch exited on its own: ${out()}`);
  } finally {
    child.kill("SIGINT");
    await Promise.race([exited, delay(10_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  assert.notEqual(child.signalCode ?? child.exitCode, null, "watch did not stop on SIGINT");
});

// ---- every other example, executed --------------------------------------------

// The two above own their verbs; everything else is run to completion and must exit 0.
const LONG_RUNNING = new Set(["edit", "watch"]);

for (const [verb, v] of Object.entries(VERBS)) {
  if (LONG_RUNNING.has(verb)) continue;
  test(`example: ${v.example}`, () => {
    // `init` is the one verb whose <dir> must NOT exist: it births a record. Every other example
    // runs against the seeded fixture. This is the only per-verb exception in the gate, and a
    // newly added verb inherits the fixture rather than needing an entry here.
    const dir = verb === "init" ? join(ROOT, `born-${verb}.zettel`) : RECORD;
    const argv = substitute(shellWords(v.example).slice(1), { dir, thread: () => freshThread(verb) });
    const out = zettel(argv); // execFileSync throws on a non-zero exit
    assert.equal(typeof out, "string");
  });
}

// ---- the OTHER front page: the package README ------------------------------
//
// npm renders README.md on the package page whether or not it ships in the tarball, so its three
// commands are read by exactly the audience `--help` is written for — someone who has never seen
// this repo. Same rule, same fixture. `edit` is not re-run here: the README's line is the same
// command the edit gate above already brings up and interrupts, and starting a second pair of
// servers to prove the same fact costs 20 seconds for nothing.
test("every command in the package README runs, too", () => {
  const readme = readFileSync(join(CLI_DIR, "README.md"), "utf8");
  const blocks = [...readme.matchAll(/```(?:bash|sh)\n([\s\S]*?)```/g)].map((m) => m[1]!);
  const commands = blocks.flatMap((b) => b.split("\n"))
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter((l) => l.startsWith("npx zettel ") || l.startsWith("zettel "));
  assert.ok(commands.length >= 3, `the README should show the walk; found ${commands.length} commands`);

  for (const command of commands) {
    const argv = shellWords(command.replace(/^npx /, "")).slice(1);
    const verb = argv[0]!;
    assert.ok(VERBS[verb], `README runs '${verb}', which is not a verb`);
    if (LONG_RUNNING.has(verb)) continue;
    const dir = verb === "init" ? join(ROOT, `readme-${verb}.zettel`) : RECORD;
    zettel(substitute(argv, { dir, thread: () => freshThread(`readme ${verb}`) }));
  }
});

// ---- THE THIRD FRONT PAGE: the pointer `zettel summon` emits ---------------
//
// Everything above is parameterised over `VERBS` — which makes it complete for the front page and
// BLIND everywhere else. The class that escapes it is not "prose", and not "semantic claims": it is
// a COMMAND-SHAPED STRING LIVING OUTSIDE THE `VERBS` MAP. `buildPointer` in summon.ts emits one,
// and it is the highest-stakes copyable text this tool produces — the single line whose entire job
// is briefing an agent that has no CLAUDE.md, no repo, and no way to check what it was handed.
// Nothing looked at it.
//
// Measured, on the pointer this branch shipped:
//   zettel reply <dir> <thread> 'a note' --butler http://127.0.0.1:4321
// exits 0 having written `a note --butler http://127.0.0.1:4321` INTO THE RECORD, with the butler
// silently unset so no roster mention is minted. Options stop parsing at a free-text verb's prose,
// so the trailing flag is content — and content in an append-only record is permanent. The briefing
// itself was the corruption vector.
//
// So the pointer's commands are EXECUTED here, exactly like `VERBS[].example`, and asserted on the
// two axes an example gate cannot see from the string alone: what the record ends up holding, and
// whether the options the pointer wrote were honoured at all.

// Nothing listens on port 1, ever. That is the point: `--butler` reaching the CLI as an OPTION
// produces the "roster unreachable" line on stderr, and `--butler` swallowed as CONTENT produces
// silence. The stderr line is the only observable difference between the two, which is precisely
// why the defect shipped.
const DEAD_BUTLER = "http://127.0.0.1:1";

const zettelCapture = (
  args: string[],
  cwd: string = ROOT,
): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, env: ENV, encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

// The commands a reader extracts from a pointer: the backticked spans whose first words are the
// CLI's own invocation, with that prefix stripped so they can be re-spawned directly.
const commandsIn = (pointer: string): string[][] => {
  const prefix = shellWords(cliInvocation());
  return [...pointer.matchAll(/`([^`]+)`/g)]
    .map((m) => shellWords(m[1]!))
    // NUL-joined, not space-joined: a token that itself contains a space would otherwise alias
    // a two-token prefix. (Written as the \0 ESCAPE — the earlier form embedded a literal NUL
    // byte in the source, which makes every grep treat this file as binary and silently skip it.)
    .filter((toks) => toks.slice(0, prefix.length).join("\0") === prefix.join("\0"))
    .map((toks) => toks.slice(prefix.length));
};

test("every command inside the summon pointer runs, and writes only what it shows", () => {
  const thread = freshThread("summon pointer");
  const line = zettel(["summon", RECORD, thread, "--butler", DEAD_BUTLER]).trim();

  // Read the pointer as the SUMMONED SESSION receives it, not as the terminal shows it: the line
  // is `ZETTEL_AGENT=… claude -p '<pointer>'`, and the pointer's own quotes are shell-escaped
  // inside it. Splitting the raw line instead hands this gate `'<markdown>'` with the quotes still
  // attached — the escaping, not the text — and every assertion below would then be about a string
  // no agent ever sees. (shellQuote's round-trip through a real bash is pinned in summon.test.ts.)
  const spoken = shellWords(line);
  assert.deepEqual(
    [spoken[1], spoken[2], spoken[4], spoken.length], ["claude", "-p", "--allowedTools", 6],
    `summon's one line is no longer 'ZETTEL_AGENT=… claude -p <pointer> --allowedTools <pattern>' — this gate reads the pointer out of it:\n${line}`,
  );
  const pointer = spoken[3]!;

  // THE GRANT, against the invocation THIS mode emits. `claude -p` is non-interactive: it cannot
  // ask anyone to approve a tool call and denies by default, so a line with no grant briefs a
  // session that is then refused the one door the briefing names. Measured on the lived walk —
  // "This command requires approval", on the read and the reply both.
  assert.equal(
    spoken[5], `Bash(${cliInvocation()}:*)`,
    `the grant must name the invocation the pointer's own commands use (${cliInvocation()}):\n${line}`,
  );
  assert.doesNotMatch(line, /dangerously-skip-permissions|bypassPermissions/,
    "a blanket bypass grants every tool; the line needs exactly one command");

  // The handle is known here — the pointer says so in its next sentence — so nothing in the
  // emitted command may ask a stranger to substitute one.
  assert.doesNotMatch(
    pointer, /THREAD-HANDLE/,
    `the pointer asks for a substitution it could have made itself (thread ${thread}):\n${pointer}`,
  );

  // The commands live in backticks inside the pointer. Extracting them is what a reader does.
  const commands = commandsIn(pointer);
  assert.ok(
    commands.length >= 2,
    `the pointer shows fewer than two runnable commands — either it stopped telling the agent how to answer, or it stopped naming the CLI the way paths.ts says to (${cliInvocation()}):\n${pointer}`,
  );

  for (const argv of commands) {
    const shown = argv.join(" ");

    // `<markdown>` and `<thread-handle>` are not placeholders a reader can act on: `<` is shell
    // redirection, so a literal-minded paste truncates the command at a file that does not exist.
    // The front page abolished this spelling; the pointer must not reintroduce it.
    for (const tok of argv) {
      assert.ok(
        !/[<>]/.test(tok),
        `the pointer hands the agent '${tok}' — angle brackets are shell redirection, not a placeholder. Use the caps vocabulary (${EXAMPLE_PLACEHOLDERS.join(", ")}):\n  ${shown}`,
      );
    }

    const substituted = substitute(argv, { dir: RECORD, thread: () => thread });
    const { status, stderr } = zettelCapture(substituted);
    assert.equal(status, 0, `the pointer's own command failed:\n  ${shown}\n${stderr}`);

    // THE FINDING. Every `--option` the pointer wrote must have reached the CLI as an option. Two
    // observations, because either one alone can be satisfied by an accident:
    //   1. it is not in the record — an option parsed as prose lands in the document, verbatim;
    //   2. it was acted on — `--butler` that parses makes the CLI read the roster, and a roster it
    //      cannot reach says so. Silence means the flag was never seen.
    const options = substituted.filter((t) => t.startsWith("--") && t !== "--");
    if (options.length > 0) {
      const record = zettel(["read", RECORD, "--comments"]);
      for (const opt of options) {
        assert.ok(
          !record.includes(opt),
          `'${opt}' from the pointer was written into the record AS CONTENT — permanent, and emitted by the line whose job is briefing agents:\n  ${shown}`,
        );
      }
    }
    if (options.includes("--butler")) {
      assert.match(
        stderr, new RegExp(`roster unreachable at ${DEAD_BUTLER.replace(/[.]/g, "\\.")}`),
        `the pointer's --butler was never honoured — the CLI never tried to read the roster, so the seat this summon exists to mint would not be mentionable:\n  ${shown}\n${stderr}`,
      );
    }
  }
});

// THE OTHER HALF OF "PASTED INTO A SECOND TERMINAL": the cwd.
//
// `cmdSummon` used to interpolate the record dir exactly as typed, so
// `zettel summon thesis.zettel <handle>`, run standing in the record's parent, emitted
// `… reply thesis.zettel THREAD-HANDLE 'your reply'`. The line is then pasted into a DIFFERENT
// terminal, and a relative path resolves against THAT terminal's cwd — which is not, in general,
// the directory the summon was run from. Measured on the shipped pointer: `zettel: no base.json
// in rec`. It failed at the last step of the acceptance walk, in the one line whose job is
// handing a thread to somebody.
//
// Driven from a REAL invocation with a relative dir and executed from an unrelated working
// directory, because that is the actual property. Asserting the string starts with `/` would pass
// for a pointer that names an absolute path to the wrong place.
test("a pointer emitted from a relative dir runs from a completely different cwd", () => {
  const thread = freshThread("relative dir");
  // Typed the way a human types it: standing in ROOT, naming the record beside them.
  const line = zettel(["summon", "thesis.zettel", thread]).trim();
  const pointer = shellWords(line)[3]!;
  const commands = commandsIn(pointer);
  assert.ok(commands.length >= 2, `the pointer must show its commands:\n${pointer}`);

  // Neither the record's parent nor anywhere beneath it.
  const elsewhere = mkdtempSync(join(tmpdir(), "zettel-elsewhere-"));

  // Nothing is substituted here at all — deliberately NOT `substitute()`, which would rewrite the
  // record's name to an absolute path and so have the harness supply the very thing the pointer is
  // on trial for. The thread placeholder used to be swapped in on this line; the pointer now emits
  // the real handle, so these commands are run exactly as they were printed.
  assert.ok(commands.every((argv) => !argv.includes("THREAD-HANDLE")), `the pointer still asks for a substitution:\n${pointer}`);
  for (const argv of commands) {
    const { status, stdout, stderr } = zettelCapture(argv, elsewhere);
    assert.equal(
      status, 0,
      `a summoned session pasting this into a second terminal gets nothing:\n  ${argv.join(" ")}\n  (cwd ${elsewhere})\n${stdout}${stderr}`,
    );
  }
  // The reply really landed, rather than exiting 0 somewhere harmless.
  assert.match(zettel(["read", RECORD, "--comments"]), /your reply/);
});

// ---- the documented refusals ----------------------------------------------
//
// "Exit 0 OR the documented refusal" — this is the other half. `comment`'s prose now says it
// refuses on an empty block, which is the first thing a reader hits: a fresh record's one block is
// empty, so `init` + `comment` is the natural (and wrong) first pair of commands.
test("documented refusal: commenting a fresh record's empty block fails and says so", () => {
  const dir = join(ROOT, "refusal.zettel");
  zettel(["init", dir]);
  const empty = blocksOf(dir).find((b) => b.text.length === 0);
  assert.ok(empty, "a fresh record's only block should be empty");
  assert.throws(
    () => zettel(["comment", dir, empty!.handle, "anything"]),
    /cannot comment an empty block/,
    "comment's prose documents this refusal",
  );
});

// ---- prose claims this fixture can settle ----------------------------------

// The front page tells a reader where handles come from. That is a factual claim about output, and
// output is exactly what a fixture can check.
//
// It used to say "No verb prints block handles yet — open threads in the editor", and this gate
// pinned the first half of that sentence while nothing pinned the second. The second half was
// FALSE: the shipped editor (tools/newsprint) has no comment affordance at all, so the front page
// sent a cold agent to a door that does not exist, and the milestone's own acceptance walk — open
// one thread, summon an agent to it — was unreachable from the product. Both halves are checked
// now, and the editor half is checked in newsprint's own source rather than taken on trust.
test("the front page's handle sourcing is true of the shipped output", () => {
  const comments = zettel(["read", RECORD, "--comments"]);
  const threads = [...comments.matchAll(/\b\d+\.[A-Za-z0-9_-]+\b/g)].map((m) => m[0]);
  assert.ok(threads.length > 0, "'read --comments prints thread and reply handles' — none appeared");
  assert.ok(FRONT_PAGE.includes("--comments"), "the front page must point at the verb that prints thread handles");

  // The block half, which is the one that was missing entirely.
  assert.ok(FRONT_PAGE.includes("--handles"), "the front page must point at the verb that prints block handles");
  assert.ok(
    namesBlock(zettel(["read", RECORD, "--handles"])),
    "'read --handles prints a block handle' — the appended block's handle did not appear",
  );
  // ...and the modes that do NOT claim to print one still do not, so the column is opt-in.
  for (const out of [comments, zettel(["read", RECORD, "--authors"]), zettel(["read", RECORD])]) {
    assert.ok(
      !namesBlock(out),
      `a read mode that does not document block handles is printing them:\n${out}`,
    );
  }
});

// `includes(BLOCK)` is WRONG here and was, latently, from the day it was written: a handle is
// `<counter>.<base64url-agent>`, so once this fixture's counters passed 100 the reply handle
// `121.anVsaWFu` contained the block handle `1.anVsaWFu` as a substring and `read --comments`
// "printed a block handle" it had never seen. Measured — it went red the moment the README grew
// two more commands. Anchor on the token, not the substring.
const namesBlock = (out: string): boolean =>
  new RegExp(String.raw`(?<![\w.-])${BLOCK.replace(/[.]/g, String.raw`\.`)}(?![\w-])`).test(out);

// THE CLAIM'S MIRROR IMAGE (Task 8, fix round 1; Task 9 closes the gap Task 8 named). Through
// M1 the front page and `edit --help` said the editor carried no comment surface, and this gate
// scanned newsprint's own source for ZERO evidence of one — the day any organ appeared, it went
// red and the sentence got rewritten (board row 24: an earlier FALSE claim, in the OTHER
// direction, sent a cold agent through a door that did not exist). M2 made that premise obsolete
// ON PURPOSE: threads are now visible, openable, answerable, resolvable, AND STARTABLE — Task 9
// wires a real selection to `writer.comment` — right in the browser. The gate is re-pointed, not
// deleted, so the SAME defect class — prose and code disagreeing about what the editor does —
// still fires the day either side drifts: if newsprint ever LOSES one of these organs while the
// prose still promises it (a silent regression), or if the prose is ever rewritten to claim
// something the code does not back.
test("the comment-margin claim matches what newsprint actually ships", () => {
  const web = join(CLI_DIR, "..", "newsprint", "web");
  const sources = readdirSync(web, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|html|css)$/.test(e.name) && !e.name.endsWith(".test.ts"))
    .map((e) => readFileSync(join(web, e.name), "utf8"));
  assert.ok(sources.length >= 3, `newsprint's surface should be more than ${sources.length} files — is this the right directory?`);

  // Comments in the SOURCE are prose about the code, not an affordance; strip line comments
  // first, then look for the organ backing each clause of the claim below.
  const code = sources.map((s) => s.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")).join("\n");
  for (const [organ, clause] of [
    [/readThreads/, "visible"],
    [/\.reply\s*\(/, "answerable"],
    [/\.resolve\s*\(/, "resolvable"],
    [/\.reopen\s*\(/, "reopenable"],
    // Task 9. Round-1 review, Important: through M2 Task 8 this file had NO organ for
    // `comment(` at all — the old "editor carries no comment surface" check was dropped rather
    // than flipped when the claim inverted, so a prose claiming "startable" (or one that quietly
    // stopped claiming it) could drift either way with nothing here to notice.
    [/\.comment\s*\(/, "startable"],
  ] as const) {
    assert.ok(
      organ.test(code),
      `newsprint no longer has a ${String(organ)} affordance, but the front page / 'edit --help' still claim threads are ${clause} there. Rewrite them, or restore the affordance.`,
    );
  }

  const claims = [FRONT_PAGE, VERBS["edit"]!.prose];
  for (const claim of claims) {
    assert.match(claim, /comment margin|comment surface/i, "the claim must actually be stated");
    assert.match(claim, /(visible|open|answer|resolv)/i, "the claim must describe what the margin actually does");
    // The "startable" clause, anchored to ITS OWN organ (`.comment(`, above) rather than folded
    // into the loose bucket just above: `/open/i` there is already satisfied by this very
    // prose's own UNRELATED "opens your browser" sentence, so a wrong or missing claim about
    // STARTING a thread could hide behind it forever (exactly the round-1 finding this test's
    // new organ entry names). This regex requires "select" and "thread" in the same sentence —
    // the one thing Task 9 actually shipped: selecting text starts a NEW thread, distinct from
    // merely opening an existing one.
    assert.match(
      claim,
      /select[^.]*\bthread\b|\bthread\b[^.]*select/i,
      "the claim must say a selection can start a new thread, not just that existing ones are visible/answerable/resolvable",
    );
  }
});

// A path named in help must be a path the tool WRITES. Drift 1 was exactly this: help kept
// describing `<dir>/.seat` after the seat moved to per-user config. The live set is not a
// hand-written list here — it is every file the fixture's own real runs created, so the check
// tracks the tool rather than someone's memory of it.
test("every file path named in help is one the tool actually writes", () => {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? [`${join(d, e.name)}/`, ...walk(join(d, e.name))] : [join(d, e.name)]);
  const written = walk(ROOT).join("\n");

  const help = [FRONT_PAGE, ...Object.values(VERBS).flatMap((x) => [x.usage, x.example, x.prose])].join("\n");
  const named = new Set([...help.matchAll(/[\w.~/-]*\.(?:json|seat)\b|\btxns\//g)].map((m) => m[0]!));
  assert.ok(named.size > 0, "help names no paths at all — this gate is watching nothing");
  for (const path of named) {
    // Compared by the last two segments, so `~/.config/zettel/seats.json` matches the fixture's
    // XDG_CONFIG_HOME copy of it without the gate having to model tilde expansion.
    const tail = path.split("/").filter(Boolean).slice(-2).join("/");
    assert.ok(
      written.includes(tail),
      `help names '${path}', and nothing the fixture ran created a matching file. Either the tool stopped writing it (drift 1's exact shape) or the fixture never exercises it.`,
    );
  }
});
