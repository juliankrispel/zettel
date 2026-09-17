import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  createAgentSupervisor, type AgentWake, type SpawnFn, type SupervisorRunner,
} from "../src/agent-supervisor.ts";

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kills: NodeJS.Signals[] = [];
  readonly pid: number;
  constructor(pid: number) { super(); this.pid = pid; }
  kill(signal: NodeJS.Signals): boolean { this.kills.push(signal); return true; }
  close(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.stdout.end(); this.stderr.end(); this.emit("close", code, signal);
  }
}

const runner = (over: Partial<SupervisorRunner> = {}): SupervisorRunner => ({
  seat: "cc/foo",
  argv: ["/usr/local/bin/claude", "-p", "{prompt}"],
  sessionIdField: "session_id",
  resumeArgv: ["/usr/local/bin/claude", "-p", "--resume", "{session}", "{prompt}"],
  timeoutMs: 60_000,
  resumeWithinMs: 1_800_000,
  ...over,
});
const wake = (over: Partial<AgentWake> = {}): AgentWake => ({
  recordId: "record-id", record: "scratch", dir: "/records/scratch.zettel",
  seat: "cc/foo", file: "julian.1.json", seq: 1, thread: "1.anVsaWFu", signed: false, ...over,
});
const recorder = () => {
  const calls: { cmd: string; args: readonly string[]; opts: Parameters<SpawnFn>[2]; child: FakeChild }[] = [];
  const spawn: SpawnFn = (cmd, args, opts) => {
    const child = new FakeChild(1000 + calls.length);
    calls.push({ cmd, args, opts, child });
    return child;
  };
  return { calls, spawn };
};
const ledger = (stateDir: string): readonly Record<string, unknown>[] => {
  const path = join(stateDir, "agent-runs.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
};

test("cold spawn uses argv only, logs locally, then same-thread work resumes", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-"));
  const sp = recorder();
  let now = Date.parse("2026-09-03T12:00:00.000Z");
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, now: () => now, id: () => `run-${++ids}` });

  supervisor.summon(runner(), wake());
  assert.equal(sp.calls.length, 1);
  assert.equal(sp.calls[0]!.cmd, "/usr/local/bin/claude");
  assert.equal(sp.calls[0]!.opts.shell, false);
  assert.equal(sp.calls[0]!.opts.cwd, "/records/scratch.zettel");
  assert.equal(sp.calls[0]!.args.includes("--resume"), false);
  assert.match(sp.calls[0]!.args.at(-1)!, /zettel_reply/);
  assert.match(sp.calls[0]!.args.at(-1)!, /suggest the smallest change that fixes the problem, one suggestion per problem, never rewrite a paragraph you were asked a question about/i);
  assert.equal(sp.calls[0]!.opts.env.ZETTEL_RECORDID, "record-id");
  assert.equal(sp.calls[0]!.opts.env.ZETTEL_RECORD, "scratch");
  assert.equal(sp.calls[0]!.opts.env.ZETTEL_SEAT, "cc/foo");
  assert.equal(sp.calls[0]!.opts.env.ZETTEL_THREAD, "1.anVsaWFu");
  assert.deepEqual(supervisor.running(), [{
    seat: "cc/foo", pid: 1000, record: "scratch", started: "2026-09-03T12:00:00.000Z",
  }]);

  sp.calls[0]!.child.stdout.write('{"type":"system","session_id":"session-1"}\n');
  sp.calls[0]!.child.stderr.write("diagnostic\n");
  now += 500;
  sp.calls[0]!.child.close(0);
  assert.deepEqual(supervisor.running(), []);
  const first = ledger(stateDir)[0]!;
  assert.equal(first.temperature, "cold");
  assert.equal(first.code, 0);
  assert.equal(first.durationMs, 500);
  assert.equal(first.sessionId, "session-1");
  assert.equal(readFileSync(join(stateDir, "agent-runs", "run-1", "stdout.log"), "utf8").includes("session-1"), true);
  assert.equal(readFileSync(join(stateDir, "agent-runs", "run-1", "stderr.log"), "utf8"), "diagnostic\n");
  assert.equal(statSync(join(stateDir, "agent-runs", "run-1")).mode & 0o777, 0o700);
  assert.equal(statSync(join(stateDir, "agent-runs", "run-1", "stdout.log")).mode & 0o777, 0o600);
  assert.equal(statSync(join(stateDir, "agent-runs.jsonl")).mode & 0o777, 0o600);

  supervisor.summon(runner(), wake({ file: "julian.2.json", seq: 2 }));
  assert.deepEqual(sp.calls[1]!.args.slice(-3, -1), ["--resume", "session-1"]);
  sp.calls[1]!.child.close();
  assert.equal(ledger(stateDir)[1]!.temperature, "resume");
  supervisor.stop();
});

test("a Codex-shaped declaration extracts thread_id and resumes through its subcommand", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-codex-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });
  // Verified against the installed `codex exec resume --help`; the fake binary keeps this a
  // provider-shape gate without starting a live Codex session.
  const codex = runner({
    argv: ["/fake/codex", "exec", "--json", "{prompt}"],
    sessionIdField: "thread_id",
    resumeArgv: ["/fake/codex", "exec", "resume", "--json", "{session}", "{prompt}"],
  });

  supervisor.summon(codex, wake());
  sp.calls[0]!.child.stdout.write('{"session_id":"wrong-provider-field"}\n');
  sp.calls[0]!.child.stdout.write('{"type":"thread.started","thread_id":"codex-thread"}\n');
  sp.calls[0]!.child.close();
  assert.equal(ledger(stateDir)[0]!.sessionId, "codex-thread");

  supervisor.summon(codex, wake({ file: "julian.2.json" }));
  assert.equal(sp.calls[1]!.cmd, "/fake/codex");
  assert.deepEqual(sp.calls[1]!.args.slice(0, 4), ["exec", "resume", "--json", "codex-thread"]);
  assert.match(sp.calls[1]!.args[4]!, /zettel_reply/);
  sp.calls[1]!.child.close();
  assert.equal(ledger(stateDir)[1]!.temperature, "resume");
  supervisor.stop();
});

test("a runner without resumeArgv caches its declared id but every start stays cold", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-declared-cold-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });
  const { resumeArgv: _resumeArgv, ...coldOnly } = runner();

  supervisor.summon(coldOnly, wake());
  sp.calls[0]!.child.stdout.write('{"session_id":"recorded-but-unused"}\n');
  sp.calls[0]!.child.close();
  assert.equal(ledger(stateDir)[0]!.sessionId, "recorded-but-unused");

  supervisor.summon(coldOnly, wake({ file: "julian.2.json" }));
  assert.equal(sp.calls[1]!.cmd, coldOnly.argv[0]);
  assert.equal(sp.calls[1]!.args.includes("--resume"), false);
  sp.calls[1]!.child.close();
  assert.equal(ledger(stateDir)[1]!.temperature, "cold");
  supervisor.stop();
});

test("other-thread, expired, and missing session ids stay cold", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-cold-"));
  const sp = recorder();
  let now = 1_000;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, now: () => now, id: () => `run-${sp.calls.length + 1}` });
  const short = runner({ resumeWithinMs: 100 });

  supervisor.summon(short, wake());
  sp.calls[0]!.child.stdout.write('{"session_id":"session-1"}\n');
  sp.calls[0]!.child.close();
  supervisor.summon(short, wake({ file: "julian.2.json", thread: "other" }));
  assert.equal(sp.calls[1]!.args.includes("--resume"), false);
  sp.calls[1]!.child.close();

  now += 101;
  supervisor.summon(short, wake({ file: "julian.3.json" }));
  assert.equal(sp.calls[2]!.args.includes("--resume"), false);
  sp.calls[2]!.child.close();
  supervisor.stop();
});

test("absent, malformed, empty, non-string, and unterminated session ids stay cold", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-bad-session-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });

  supervisor.summon(runner(), wake());
  sp.calls[0]!.child.stdout.write('diagnostic\n{}\n{"session_id":""}\n{"session_id":12}\n');
  sp.calls[0]!.child.stdout.write('{"session_id":"unterminated"}');
  sp.calls[0]!.child.close();
  assert.equal("sessionId" in ledger(stateDir)[0]!, false);

  supervisor.summon(runner(), wake({ file: "julian.2.json" }));
  assert.equal(sp.calls[1]!.args.includes("--resume"), false);
  sp.calls[1]!.child.close();
  assert.equal(ledger(stateDir)[1]!.temperature, "cold");
  supervisor.stop();
});

test("one process per seat queues latest work per thread and drains threads in order", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-queue-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });

  supervisor.summon(runner(), wake());
  supervisor.summon(runner(), wake()); // duplicate file: no-op
  supervisor.summon(runner(), wake({ file: "julian.2.json" }));
  supervisor.summon(runner(), wake({ file: "julian.3.json" })); // replaces pending same-thread work
  supervisor.summon(runner(), wake({
    recordId: "other-id", record: "other", dir: "/records/other.zettel",
    file: "julian.4.json", thread: "other",
  }));
  assert.equal(sp.calls.length, 1);
  assert.equal(supervisor.usesDirectory("/records/scratch.zettel"), true);
  assert.equal(supervisor.usesDirectory("/records/other.zettel"), true, "queued work also holds its path");

  sp.calls[0]!.child.close();
  assert.equal(sp.calls.length, 2);
  assert.equal(sp.calls[1]!.opts.env.ZETTEL_FILE, "julian.3.json");
  sp.calls[1]!.child.close();
  assert.equal(sp.calls.length, 3);
  assert.equal(sp.calls[2]!.opts.env.ZETTEL_FILE, "julian.4.json");
  assert.equal(sp.calls[2]!.opts.cwd, "/records/other.zettel");
  sp.calls[2]!.child.close();
  supervisor.stop();
});

test("timeout sends one SIGTERM and writes no ledger row until the child really closes", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-timeout-"));
  const sp = recorder();
  const timedOut: AgentWake[] = [];
  const now = Date.parse("2026-09-03T13:00:00.000Z");
  const supervisor = createAgentSupervisor({
    stateDir, spawn: sp.spawn, now: () => now, id: () => "run-timeout",
    onTimeout: (w) => { timedOut.push(w); },
  });
  supervisor.summon(runner({ timeoutMs: 10 }), wake());
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(sp.calls[0]!.child.kills, ["SIGTERM"]);
  assert.equal(timedOut.length, 1);
  assert.equal(supervisor.usesDirectory("/records/scratch.zettel"), true, "a surviving timed-out child still holds its cwd");
  assert.deepEqual(supervisor.running(), [{
    seat: "cc/foo", pid: 1000, record: "scratch", started: "2026-09-03T13:00:00.000Z",
  }]);
  assert.deepEqual(ledger(stateDir), [], "a SIGTERM-ignoring child has not exited, so it has no ledger row");
  sp.calls[0]!.child.close(null, "SIGTERM");
  assert.equal(ledger(stateDir)[0]!.timedOut, true);
  supervisor.stop();
});

test("spawn error releases the seat honestly; stop signals children and drops pending work", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-error-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });
  supervisor.summon(runner(), wake());
  sp.calls[0]!.child.emit("error", new Error("ENOENT"));
  assert.deepEqual(supervisor.running(), []);
  assert.equal(ledger(stateDir)[0]!.code, null);
  assert.equal(ledger(stateDir)[0]!.error, "ENOENT");

  supervisor.summon(runner(), wake({ file: "julian.2.json" }));
  supervisor.summon(runner(), wake({ file: "julian.3.json", thread: "other" }));
  supervisor.stop();
  assert.deepEqual(sp.calls[1]!.child.kills, ["SIGTERM"]);
  sp.calls[1]!.child.close();
  assert.equal(sp.calls.length, 2, "shutdown must not drain pending work");
});

test("a resumed-template spawn error keeps the resume temperature", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-resume-error-"));
  const sp = recorder();
  let ids = 0;
  const spawn: SpawnFn = (cmd, args, opts) => {
    if (cmd === "/missing/resume-wrapper") throw new Error("resume executable missing");
    return sp.spawn(cmd, args, opts);
  };
  const supervisor = createAgentSupervisor({ stateDir, spawn, id: () => `run-${++ids}` });
  const configured = runner({
    resumeArgv: ["/missing/resume-wrapper", "{session}", "{prompt}"],
  });

  supervisor.summon(configured, wake());
  sp.calls[0]!.child.stdout.write('{"session_id":"session-1"}\n');
  sp.calls[0]!.child.close();
  supervisor.summon(configured, wake({ file: "julian.2.json" }));

  assert.equal(ledger(stateDir)[1]!.temperature, "resume");
  assert.equal(ledger(stateDir)[1]!.error, "resume executable missing");
  assert.deepEqual(supervisor.running(), []);
  supervisor.stop();
});

// THE BRIEFING IS THE GUEST'S WHOLE WORLD, so it is gated as text rather than left to drift.
//
// On 2026-09-03 `archivist/claude` was summoned twice into a signed record and answered neither
// time. The run log shows why: the briefing said "write your result back with zettel post", and
// that sentence was wrong three ways at once. The CLI it named was not on the guest's PATH (the
// butler runs under launchd's `/usr/bin:/bin:/usr/sbin:/sbin`); the CLI cannot write a signed
// record at all, whatever the PATH; and `post` opens a NEW record-scoped thread, which is the
// wrong act even when it lands, because a summon is an answer owed to an existing conversation.
// The guest spent its entire 180s budget hunting for a door and was SIGTERMed mid-search.
//
// So: name the thread, name the reply verb, name the door the runner actually mounted, and never
// say `post`. A guest under a timer must not spend it discovering what it was given.
test("the briefing names the thread, the reply verb, and the open door — never `post`", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-briefing-"));
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `run-${++ids}` });

  supervisor.summon(runner(), wake({ signed: true }));
  const brief = sp.calls[0]!.args.at(-1)!;

  assert.match(brief, /cc\/foo/, "names the seat it is answering as");
  assert.match(brief, /1\.anVsaWFu/, "names the thread handle it was summoned to");
  assert.match(brief, /zettel_reply/, "names the reply tool by name");
  assert.match(brief, /zettel_suggest/, "names the in-text proposal tool");
  assert.doesNotMatch(brief, /Never open a new thread/, "proposal threads must be allowed");
  assert.match(brief, /zettel_read/, "names the read tool by name");
  assert.match(brief, /scratch/, "names the record, which zettel_reply takes as an argument");
  // The whole defect in one assertion: `post` must not appear as a verb the guest could reach for.
  assert.doesNotMatch(brief, /\bposts?\b/i, "never directs the guest to open a new thread");
  // Signed: the CLI is not a door here, and saying otherwise sends the guest at a refusal.
  assert.match(brief, /signed/, "states that this record is signed");
  assert.doesNotMatch(brief, /zettel reply\b/, "does not offer the CLI verb on a signed record");

  sp.calls[0]!.child.close(0); // one process per seat: the next summon spawns only once this ends
  supervisor.summon(runner(), wake({ file: "julian.2.json", thread: "9.anVsaWFu", signed: false }));
  const unsigned = sp.calls[1]!.args.at(-1)!;
  assert.match(unsigned, /9\.anVsaWFu/, "carries the second thread's own handle");
  assert.match(unsigned, /zettel_reply/, "still leads with the MCP door");
  assert.doesNotMatch(unsigned, /\bposts?\b/i, "never directs the guest to open a new thread");
  supervisor.stop();
});

test("working claims follow actual runs, branches, timeout and shutdown, never queued work", async () => {
  const sp = recorder();
  let ids = 0;
  const supervisor = createAgentSupervisor({
    stateDir: mkdtempSync(join(tmpdir(), "supervisor-working-")),
    spawn: sp.spawn, id: () => `run-${++ids}`, now: () => 42,
  });
  const dir = wake().dir;
  const snapshots: unknown[] = [];
  const unsubscribe = supervisor.subscribeWorking(dir, () => snapshots.push(supervisor.workingClaims(dir)));
  supervisor.summon(runner(), wake({ branch: "root" }));
  assert.deepEqual(supervisor.workingClaims(dir), [{ seat: "cc/foo", thread: wake().thread, file: wake().file, since: 42, branch: "root" }]);
  assert.deepEqual(supervisor.workingClaims("/other"), []);
  supervisor.summon(runner({ timeoutMs: 10 }), wake({ file: "julian.2.json", branch: "next" }));
  assert.equal(snapshots.length, 1, "queueing cannot move the spinner");
  sp.calls[0]!.child.close();
  assert.equal(supervisor.workingClaims(dir)[0]?.branch, "next");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(supervisor.workingClaims(dir), [], "timeout withdraws working even if SIGTERM is ignored");
  sp.calls[1]!.child.close();
  supervisor.summon(runner(), wake({ file: "julian.3.json" }));
  sp.calls[2]!.child.emit("error", new Error("ENOENT"));
  assert.deepEqual(supervisor.workingClaims(dir), []);
  supervisor.summon(runner(), wake({ file: "julian.4.json" }));
  supervisor.stop();
  assert.deepEqual(supervisor.workingClaims(dir), []);
  unsubscribe();
  const count = snapshots.length;
  sp.calls[3]!.child.close();
  assert.equal(snapshots.length, count);
});

for (const [label, reply, branch, placement] of [
  ["top-level", "ask", "ask", /top-level: omit replyTo/],
  ["branch", "ask", "root", /set replyTo root, the branch root/],
  ["older top-level", "ask", undefined, /top-level: omit replyTo/],
] as const) {
  test(`staff briefing: ${label} answers once at its placement, then attaches edits`, () => {
    const sp = recorder();
    const supervisor = createAgentSupervisor({ stateDir: mkdtempSync(join(tmpdir(), "staff-brief-")), spawn: sp.spawn });
    supervisor.summon(runner(), wake({ reply, ...(branch === undefined ? {} : { branch }) }));
    const brief = sp.calls[0]!.args.at(-1)!;
    assert.match(brief, /answer in ONE reply with zettel_reply/);
    assert.match(brief, placement);
    assert.match(brief, /one reply may contain multiple paragraphs and lists/);
    assert.doesNotMatch(brief, /three plain sentences|no bullets|no bold/);
    assert.match(brief, /exact turn asking is ask/);
    assert.match(brief, /After writing your answer.*attach on every zettel_suggest/);
    assert.match(brief, /Do not pass note or replyTo/);
    assert.doesNotMatch(brief, /separate the beats|reply per beat|optional replyTo/);
    supervisor.stop();
    sp.calls[0]!.child.close();
  });
}


// ROW 113 — THE BRIEFING NAMES A RECORD THAT EXISTS, OR SAYS NOTHING.
//
// From row 112 until row 113 this briefing told every staff on every run to "write a notebook
// handoff for the next session", and nothing called a notebook existed in the codebase. These
// gates are the whole of that fix: the sentence appears only when a notebook was actually made,
// and it names it.
test("the briefing names the seat's notebook and tells the staff to read it first", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-notebook-"));
  const sp = recorder();
  const asked: string[] = [];
  const supervisor = createAgentSupervisor({
    stateDir, spawn: sp.spawn,
    notebook: (seat) => { asked.push(seat); return `${seat.replace("/", "-")}'s notebook`; },
  });

  supervisor.summon(runner(), wake());
  const prompt = sp.calls[0]!.args.at(-1)!;

  assert.deepEqual(asked, ["cc/foo"], "asked once, for the runner's own seat");
  assert.match(prompt, /Your notebook is the record "cc-foo's notebook"/);
  assert.match(prompt, /Read it with zettel_read \(record "cc-foo's notebook"\) BEFORE you start/);
  assert.match(prompt, /zettel_append \(record "cc-foo's notebook", seat cc\/foo\)/);
});

test("no notebook, no sentence about one — and the summons still goes out", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-no-notebook-"));
  const sp = recorder();
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, notebook: () => null });

  supervisor.summon(runner(), wake());
  const prompt = sp.calls[0]!.args.at(-1)!;

  assert.equal(sp.calls.length, 1, "the staff is summoned whether or not it has a memory");
  assert.doesNotMatch(prompt, /notebook/i);
  assert.match(prompt, /The durable record is the answer channel\./);
});

test("a notebook that throws is logged and costs the summons nothing", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-notebook-throws-"));
  const sp = recorder();
  const logged: string[] = [];
  const supervisor = createAgentSupervisor({
    stateDir, spawn: sp.spawn, log: (message) => logged.push(message),
    notebook: () => { throw new Error("the keystore is unreadable"); },
  });

  supervisor.summon(runner(), wake());

  assert.equal(sp.calls.length, 1);
  assert.doesNotMatch(sp.calls[0]!.args.at(-1)!, /notebook/i);
  assert.equal(logged.filter((line) => line.includes("the keystore is unreadable")).length, 1);
});

test("a host that supplies no notebook function at all is the old behaviour, minus the empty promise", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-notebook-absent-"));
  const sp = recorder();
  createAgentSupervisor({ stateDir, spawn: sp.spawn }).summon(runner(), wake());
  assert.doesNotMatch(sp.calls[0]!.args.at(-1)!, /notebook/i);
});

// ---- the runner's own env: the account it answers from (2026-09-14) --------------------------

test("a runner's env block reaches the child, and the host's wake facts still win over it", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-"));
  const sp = recorder();
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, now: () => 0, id: () => "run-env" });
  supervisor.summon(runner({ env: { CLAUDE_CONFIG_DIR: "/Users/someone/.claude-work", ZETTEL_SEAT: "impostor" } }), wake());
  assert.equal(sp.calls.length, 1);
  const env = sp.calls[0]!.opts.env;
  assert.equal(env.CLAUDE_CONFIG_DIR, "/Users/someone/.claude-work", "the account travels to the child");
  assert.equal(env.ZETTEL_SEAT, "cc/foo", "a runner env cannot rename the seat the host summoned");
  assert.equal(env.PATH, process.env.PATH, "the host's own environment is still the base");
});

test("a runner without an env block spawns exactly as before", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-supervisor-"));
  const sp = recorder();
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, now: () => 0, id: () => "run-noenv" });
  supervisor.summon(runner(), wake());
  assert.equal("CLAUDE_CONFIG_DIR" in sp.calls[0]!.opts.env, "CLAUDE_CONFIG_DIR" in process.env);
});


test("a chosen command receives cold and resume arguments as data in its shell", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "agent-command-"));
  const sp = recorder();
  const supervisor = createAgentSupervisor({ stateDir, spawn: sp.spawn, id: () => `command-${sp.calls.length}` });
  const selected = runner({ command: { name: "claude-work", shell: "/bin/zsh" } });
  supervisor.summon(selected, wake());
  const cold = sp.calls[0]!;
  assert.equal(cold.cmd, "/bin/zsh");
  assert.equal(cold.opts.detached, true);
  assert.equal(cold.args[1], 'set +m\nclaude-work "$@"');
  assert.equal(cold.args[3], "-p");
  cold.child.stdout.write(JSON.stringify({ session_id: "resume-me" }) + "\n");
  cold.child.close();
  supervisor.summon(selected, wake({ file: "julian.2.json" }));
  assert.ok(sp.calls[1]!.args.includes("resume-me"));
  assert.equal(sp.calls[1]!.cmd, "/bin/zsh");
  supervisor.stop();
});


test("stopping a shell command also terminates its child process", { skip: !existsSync("/bin/zsh") }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-command-stop-"));
  const pidFile = join(dir, "child-pid");
  writeFileSync(join(dir, ".zshrc"), 'claude-work() { sleep 60 & echo $! > "$CHILD_PID_FILE"; wait; }\n');
  const supervisor = createAgentSupervisor({ stateDir: dir });
  let pid: number | undefined;
  try {
    supervisor.summon(runner({ command: { name: "claude-work", shell: "/bin/zsh" },
      env: { ZDOTDIR: dir, CHILD_PID_FILE: pidFile } }), wake({ dir }));
    const until = Date.now() + 3000;
    while (!existsSync(pidFile) && Date.now() < until) await new Promise(r => setTimeout(r, 20));
    assert.ok(existsSync(pidFile));
    pid = Number(readFileSync(pidFile, "utf8").trim());
    process.kill(pid, 0);
    supervisor.stop();
    let alive = true;
    while (Date.now() < until) {
      try { process.kill(pid, 0); } catch { alive = false; break; }
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(alive, false, "the function's child must not survive stopping the agent");
  } finally {
    supervisor.stop();
    if (pid !== undefined) { try { process.kill(pid, "SIGKILL"); } catch {} }
  }
});
