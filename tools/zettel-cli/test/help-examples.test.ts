import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";
import { serializePositionId } from "@zettel/model";
import { VERBS, FRONT_PAGE, EXAMPLE_PLACEHOLDERS } from "../src/help.ts";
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
writeFileSync(join(ROOT, "diagram.png"), Buffer.from("89504e470d0a1a0a", "hex"));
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
let REMOVE_BLOCK = "";
const built = (() => {
  zettel(["init", RECORD]);
  zettel(["append", RECORD, "The argument begins **here**."]);
  zettel(["append", RECORD, "Disposable help-example block."]);
  // Stores the seat in the per-user config file `seat`'s prose names. The fixture runs this
  // because the last gate in this file checks every path help names against the files the tool
  // actually wrote — and a seat resolved from ZETTEL_AGENT, as this fixture's is, is deliberately
  // NOT persisted, so nothing else here would ever create it. Harmless to the other examples: a
  // stored seat is the last link in the chain, and ZETTEL_AGENT outranks it.
  zettel(["seat", RECORD, SEAT]);
  const blocks = blocksOf(RECORD);
  const block = blocks.find((b) => b.text === "The argument begins here.");
  assert.ok(block, "fixture: the appended block must be non-empty");
  BLOCK = block!.handle;
  const disposable = blocks.find((b) => b.text === "Disposable help-example block.");
  assert.ok(disposable, "fixture: remove needs its own disposable block");
  REMOVE_BLOCK = disposable!.handle;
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

// One FRESH reply per example that needs one (REPLY-HANDLE, Task 8). `retract`'s one-positional
// REPLY form retracts the specific reply named — the whole reason this slice exists
// (docs/cli-reply-handle-grammar-finding.md) — so sharing a reply across examples would make
// THAT example's gate order-dependent, exactly the reason freshThread above is per-example.
//
// `reply`'s own success line never prints the reply IT JUST MINTED — only the thread handle, plus
// (courtesy case only) an echo of whatever handle the caller passed in. So the newly minted
// handle is read back the way a real user would find it: `read --thread` prints `reply=` on
// every reply, and the one just written is the last one on a thread this helper owns exclusively.
const freshReply = (label: string): string => {
  const thread = freshThread(`${label}-reply`);
  zettel(["reply", RECORD, thread, `reply seed for the ${label} example`]);
  const out = zettel(["read", RECORD, "--thread", thread]);
  const handles = [...out.matchAll(/reply=(\S+)/g)].map((m) => m[1]!);
  assert.ok(handles.length > 0, `fixture: read --thread must print the new reply's handle, got: ${out}`);
  return handles[handles.length - 1]!;
};

// ---- the substitution seam -------------------------------------------------
//
// An example carries exactly two kinds of token the gate must replace: the record's name, whose
// spelling is fixed by a gate in help.test.ts, and a handle placeholder from EXAMPLE_PLACEHOLDERS.
// Everything else is executed byte-for-byte as a reader would paste it.
const substitute = (
  argv: readonly string[],
  ctx: { dir: string; thread: () => string; reply: () => string; block?: string },
): string[] => {
  let thread: string | null = null;
  let rootDir: string | undefined;
  let reply: string | null = null;
  return argv.map((tok) => {
    if (tok === "thesis.zettel") return ctx.dir;
    if (tok === "BLOCK-HANDLE") return ctx.block ?? BLOCK;
    if (tok === "THREAD-HANDLE") return (thread ??= ctx.thread());
    if (tok === "REPLY-HANDLE") return (reply ??= ctx.reply());
    // SHAPE-VALID, and deliberately not a live token: `watch --resume` refuses a malformed one
    // before it connects, so the example could not even start with the placeholder left literal.
    // Nothing here can mint a real token (that needs a butler this gate never starts), and the
    // example's own butler URL contacts nothing — what is under test is that the example RUNS.
    if (tok === "RESUME-TOKEN") return "an-epoch-from-a-prior-run.0";
    // SHAPE-VALID and deliberately dead, exactly like RESUME-TOKEN above: `--server` parses the
    // origin before it connects, so a literal placeholder is refused and the example never runs.
    // Port 1 on loopback contacts nothing, which is what this gate wants -- what is under test is
    // that the example RUNS, not that a server answers.
    if (tok === "SERVER-ORIGIN") return "http://127.0.0.1:1";
    // A REAL, EXISTING folder: `roots add` refuses a path it cannot read, so a placeholder that
    // resolved to something imaginary would make the example refuse and the gate would be
    // asserting that a refusal runs, not that the verb does.
    if (tok === "ROOT-DIR") return (rootDir ??= mkdtempSync(join(tmpdir(), "example-root-")));
    return tok;
  });
};

// A placeholder with no substitution above would silently execute as the literal string and the
// verb would refuse — a green-looking gate that never ran the example. Fail loudly instead.
test("the gate substitutes every placeholder the vocabulary declares", () => {
  const substituted = substitute([...EXAMPLE_PLACEHOLDERS], { dir: "d", thread: () => "T", reply: () => "R" });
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

// Reclaim after a failed stop — never the stop itself, which is the behaviour under test.
//
// This used to ask the OS who held a port and SIGKILL them, which reclaims a stranger's server
// as readily as this test's own. It reaps by IDENTITY instead: `spawnVerb` starts every
// long-running verb `detached`, making it a process-group leader, so the negative pid reaches
// the whole tree that verb fathered — including the butler and newsprint that `zettel edit`
// spawns for itself — and reaches nothing else.
//
// Reclaiming still matters as much as it did, and for the reason recorded below: `zettel edit`'s
// children inherit THIS test's pipes, so an orphan keeps the pipe open and the suite hangs
// instead of failing. A gate whose failure mode is a wedged machine is not a gate.
const reap = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* the group is already gone */ }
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
    // `detached` so this verb heads its own process group and everything it spawns can be
    // reaped by identity afterwards — see `reap`.
    cwd: ROOT, env: ENV, stdio: ["ignore", "pipe", "pipe"], detached: true,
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
  const argv = substitute(shellWords(VERBS["edit"]!.example).slice(1), { dir: RECORD, thread: () => "", reply: () => "" });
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
    // SIGINT to the one pid — whether it reaches the children is the claim under test, so it
    // must not be delivered to them by any other route.
    child.kill("SIGINT");
    await Promise.race([exited, delay(10_000)]);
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
  //
  // `freed` is read AFTER this, so the reclaim cannot decide the verdict: what is asserted is
  // what SIGINT did, and this only stops the failure from wedging the machine.
  reap(child);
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
  const argv = substitute(shellWords(VERBS["watch"]!.example).slice(1), { dir: RECORD, thread: () => "", reply: () => "" });
  const { child, out, exited } = spawnVerb(argv);
  try {
    const up = await waitFor(() => (/watching .*txns/.test(out()) ? true : null), 60_000);
    assert.ok(up, `watch never reported that it was watching. Output:\n${out()}`);
    assert.equal(child.exitCode, null, `watch exited on its own: ${out()}`);
  } finally {
    child.kill("SIGINT");
    await Promise.race([exited, delay(10_000)]);
    // `watch` spawns nothing of its own here, so the group is just this pid — but reaping the
    // group is what every long-running verb in this file does, and a rule with one exception in
    // it is a rule someone has to remember.
    reap(child);
  }
  assert.notEqual(child.signalCode ?? child.exitCode, null, "watch did not stop on SIGINT");
});

// ---- every other example, executed --------------------------------------------

// The two above own their verbs; everything else is run to completion and must exit 0.
const LONG_RUNNING = new Set(["edit", "watch"]);

for (const [verb, v] of Object.entries(VERBS)) {
  if (LONG_RUNNING.has(verb)) continue;
  for (const [exampleIndex, example] of [v.example, ...(v.additionalExamples ?? [])].entries()) {
    test(`example: ${example}`, () => {
      // `init` is the one verb whose <dir> must NOT exist: it births a record. Every other example
      // runs against the seeded fixture. Remove gets a separate block so its example cannot make a
      // later example's BLOCK-HANDLE stale.
      const dir = verb === "init" ? join(ROOT, `born-${verb}-${exampleIndex}.zettel`) : RECORD;
      const argv = substitute(shellWords(example).slice(1), {
        dir,
        thread: () => freshThread(`${verb}-${exampleIndex}`),
        reply: () => freshReply(`${verb}-${exampleIndex}`),
        block: verb === "remove" ? REMOVE_BLOCK : BLOCK,
      });
      const out = zettel(argv); // execFileSync throws on a non-zero exit
      assert.equal(typeof out, "string");
    });
  }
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
    zettel(substitute(argv, { dir, thread: () => freshThread(`readme ${verb}`), reply: () => freshReply(`readme ${verb}`) }));
  }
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

// Unlike a copied list of parser features, this gate asks the shipped CLI the same question the
// help answers. It covers every advertised append block and inline mark, pins code-span Markdown
// round-tripping, and executes each named boundary refusal. A grammar change can therefore widen
// neither the validator nor the prose alone without making this test explain the disagreement.
test("append help's Markdown grammar is true of the shipped write and read paths", () => {
  const dir = join(ROOT, "append-help-grammar.zettel");
  zettel(["init", dir]);

  const markdown = [
    "# H1",
    "",
    "## H2",
    "",
    "### H3",
    "",
    "Paragraph **bold** *italic* [link](https://example.com) `code` and ``a ` tick``.",
    "",
    "- bullet",
    "  - nested bullet",
    "",
    "1. ordered",
    "  1. nested ordered",
    "",
    "> quoted **bold** and `code`",
    "",
    "```ts",
    "const value = ops[1].node;",
    "```",
    "",
    `![diagram](assets/${"a".repeat(64)}.png)`,
  ].join("\n");
  zettel(["append", dir, markdown]);

  assert.equal(
    zettel(["read", dir, "--markdown"]).trim(),
    markdown.replace("*italic*", "_italic_"),
    "every advertised construct must survive append and faithful Markdown reading",
  );

  assert.throws(
    () => zettel(["append", dir, "#### H4"]),
    /unsupported heading level 4.*h1, h2, h3/,
  );
  assert.throws(
    () => zettel(["append", dir, "- top\n  - nested\n    - too deep"]),
    /list nesting deeper than one level is not yet supported/,
  );
  assert.throws(
    () => zettel(["append", dir, "| a | b |\n| --- | --- |\n| 1 | 2 |"]),
    /markdown tables are not yet supported.*Nothing was written/,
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
// one thread, mention an agent in it — was unreachable from the product. Both halves are checked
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
    // Newsprint intentionally enters through the structured door. Looking for the retired
    // ambiguous `.reply(` spelling would report this architecture fix as a missing affordance.
    [/\.replyBlocks\s*\(/, "answerable"],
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
