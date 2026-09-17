import { commandArgv, type RunnerCommand } from "./runner-command.ts";
import { spawn as nodeSpawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { WorkingClaim } from "./server.ts";

export interface SupervisorRunner {
  readonly command?: RunnerCommand;
  readonly seat: string;
  readonly argv: readonly string[];
  readonly sessionIdField: string;
  readonly resumeArgv?: readonly string[];
  readonly timeoutMs: number;
  readonly resumeWithinMs: number;
  /** The runner's own variables (its account, see runners-config.ts `env`); never above the wake facts. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface AgentWake {
  readonly recordId: string | null;
  readonly record: string;
  readonly dir: string;
  readonly seat: string;
  readonly file: string;
  readonly seq: number | null;
  readonly thread: string;
  /**
   * Is this record signed (`tv:1`)? Decided by the caller, which has already loaded and classified
   * the record — the butler stays dependency-free and never opens one itself.
   *
   * The briefing needs it because the two record kinds have DIFFERENT open doors, and naming the
   * wrong one costs a guest its whole budget. A dispatched wake always has SOME writable door:
   * `decideDispatch` refuses a signed record's mention outright when the seat holds no grant
   * ("no grant"), so `signed` here means signed AND granted.
   */
  readonly signed: boolean;
  readonly branch?: string;
  readonly reply?: string;
}

interface ChildLike {
  readonly pid?: number;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

interface SpawnOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly shell: false;
  readonly detached?: boolean;
  readonly stdio: ["ignore", "pipe", "pipe"];
}

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildLike;

interface SupervisorOptions {
  readonly stateDir: string;
  readonly spawn?: SpawnFn;
  readonly now?: () => number;
  readonly id?: () => string;
  readonly onTimeout?: (wake: AgentWake) => void | Promise<void>;
  readonly log?: (message: string) => void;
  /**
   * This seat's notebook — the record its memory lives in (row 113), or `null` when this host
   * cannot make one. Injected rather than reached for: making a record needs custody, a keystore
   * and this host's own seat, none of which the butler may know about (its zero-dependency law),
   * so `serve-verb.ts` supplies the whole answer and this module only names it to the staff.
   *
   * Called once per RUN, not cached: a notebook deleted between runs is remade, and a host that
   * starts holding custody halfway through a day starts answering with a name.
   */
  readonly notebook?: (seat: string) => string | null;
}

interface Job { readonly runner: SupervisorRunner; readonly wake: AgentWake }
interface Session { readonly id: string; readonly at: number }
interface Active {
  readonly job: Job;
  readonly child: ChildLike;
  readonly runId: string;
  readonly started: number;
  readonly temperature: "cold" | "resume";
  readonly stdoutFd: number;
  readonly stderrFd: number;
  timer: NodeJS.Timeout;
  sessionId?: string;
  stdoutTail: string;
  timedOut: boolean;
  finished: boolean;
}

const defaultSpawn: SpawnFn = (command, args, options) => {
  const child = nodeSpawn(command, [...args], options);
  if (options.detached) {
    // A shell function can spawn Claude as a child: stopping the staff must stop both.
    child.kill = (signal = "SIGTERM") => {
      try { if (child.pid !== undefined) process.kill(-child.pid, signal); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
    };
  }
  return child as unknown as ChildLike;
};
const sessionKey = (wake: AgentWake): string => JSON.stringify([wake.recordId ?? wake.record, wake.seat, wake.thread]);
const conversationKey = (wake: AgentWake): string => JSON.stringify([wake.recordId ?? wake.record, wake.thread]);

// WHAT A GUEST UNDER A TIMER IS OWED: the thread, the verb, and the door — concretely.
//
// This text used to say "write your result back with zettel post", and every clause of that was a
// trap. `post` opens a NEW record-scoped thread, so even a guest that succeeded answered beside
// the question rather than into it. `zettel` is a CLI the guest usually cannot reach: the butler
// runs under launchd's minimal PATH, and on a signed record no CLI verb can write at all. The
// runner config mounts the MCP tools deliberately, so the briefing names them — surface-agnostic
// wording is for specs; this is instructions to a stranger with three minutes.
const promptFor = (wake: AgentWake, notebook: string | null): string =>
  `You are ${wake.seat}, summoned for thread ${wake.thread} of record "${wake.record}" ` +
  `(${wake.dir}) by transaction ${wake.file}. ` +
  `Read it with zettel_read, do the work it asks for, then answer in ONE reply with zettel_reply: ` +
  `handle ${wake.thread}, record "${wake.record}", seat ${wake.seat}. ` +
  (wake.branch !== undefined && wake.branch !== wake.reply
    ? `The summons came from inside a branch: set replyTo ${wake.branch}, the branch root, so your answer lands at the end of that branch. `
    : `The summons is top-level: omit replyTo so your answer lands at the end of the thread's main list. `) +
  (wake.reply === undefined ? "" : `The exact turn asking is ${wake.reply}; read it for context. `) +
  `Keep each answer together in one reply; one reply may contain multiple paragraphs and lists. After writing your answer, use its returned reply handle ` +
  `as attach on every zettel_suggest: record, handle (the block from zettel_read), text (the desired ` +
  `block text), thread ${wake.thread}, attach (your answer's reply handle), and seat ${wake.seat}. ` +
  `Do not pass note or replyTo to these suggestions: the answer is their shared note. ` +
  `File concrete wording changes in the text for the human to Accept or Reject. ` +
  `Advice without a proposed text change stays in your answer. ` +
  `Suggest the smallest change that fixes the problem, one suggestion per problem, never rewrite a paragraph you were asked a question about. ` +
  `Match the task and the person reading: lead with the outcome, then give the detail needed to understand it. ` +
  `Use short paragraphs, lists, and restrained emphasis when they improve readability; format code identifiers as code and link commits or PRs when available. ` +
  `Separate decisions or questions for the person from the implementation report, and state your recommendation. ` +
  `Keep simple answers brief; give coding reviews and implementation reports enough structure and technical detail to be useful. ` +
  `Being available as staff does not change your role, expertise, or personality. ` +
  `If you need a person to act, mention them — a reply that does not name them is an answer, not an ask. ` +
  (wake.signed
    ? `This record is signed, so no zettel CLI verb can write to it; the zettel_* MCP tools are ` +
      `your only door, and your seat is already granted at it. `
    : `This record is unsigned; use the zettel_* MCP tools, which are mounted for you. `) +
  `The durable record is the answer channel. ` +
  // THE NOTEBOOK SENTENCE ONLY SHIPS WHEN THERE IS A NOTEBOOK. From row 112 until row 113 this
  // said "Before exiting, write a notebook handoff for the next session" unconditionally, and
  // nothing called a notebook existed -- every staff on every run was told to write into thin
  // air. A briefing is instructions to a stranger with three minutes; naming a record that is not
  // there costs one of those minutes and teaches the reader that the instructions are decorative.
  (notebook === null
    ? ""
    : `Your notebook is the record "${notebook}": it is your memory between sessions, and it is `
      + `where the person you work for leaves standing instructions. Read it with zettel_read `
      + `(record "${notebook}") BEFORE you start. Before exiting, append what the next session `
      + `needs to know with zettel_append (record "${notebook}", seat ${wake.seat}) -- what you `
      + `learned about this record and this person, not what you did, which the record already says.`);

const argvFor = (
  runner: SupervisorRunner, wake: AgentWake, resume: string | null, notebook: string | null,
): readonly string[] => {
  const template = resume === null ? runner.argv : runner.resumeArgv!;
  const prompt = promptFor(wake, notebook);
  return template.map((arg) => arg === "{prompt}" ? prompt : arg === "{session}" ? resume! : arg);
};

const captureSession = (active: Active, chunk: Buffer | string): void => {
  const text = active.stdoutTail + chunk.toString();
  const lines = text.split("\n");
  active.stdoutTail = lines.pop() ?? "";
  for (const line of lines) {
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      const sessionId = value[active.job.runner.sessionIdField];
      if (typeof sessionId === "string" && sessionId !== "") active.sessionId = sessionId;
    } catch { /* stdout is a log first; non-JSON lines are valid diagnostics */ }
  }
};

export const createAgentSupervisor = (options: SupervisorOptions) => {
  const spawn = options.spawn ?? defaultSpawn;
  const now = options.now ?? Date.now;
  const id = options.id ?? (() => `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
  const runsDir = join(options.stateDir, "agent-runs");
  const ledgerPath = join(options.stateDir, "agent-runs.jsonl");
  const activeBySeat = new Map<string, Active>();
  const pendingBySeat = new Map<string, Map<string, Job>>();
  const sessions = new Map<string, Session>();
  let stopping = false;
  const workingListeners = new Map<string, Set<() => void>>();
  const workingChanged = (dir: string): void => {
    for (const listener of workingListeners.get(dir) ?? []) listener();
  };

  mkdirSync(runsDir, { recursive: true, mode: 0o700 });

  const drain = (seat: string): void => {
    if (stopping) return;
    const pending = pendingBySeat.get(seat);
    const next = pending?.entries().next().value as [string, Job] | undefined;
    if (next === undefined) return;
    pending!.delete(next[0]);
    if (pending!.size === 0) pendingBySeat.delete(seat);
    start(next[1]);
  };

  const finish = (active: Active, code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
    if (active.finished) return;
    active.finished = true;
    clearTimeout(active.timer);
    closeSync(active.stdoutFd);
    closeSync(active.stderrFd);
    const exited = now();
    if (active.sessionId !== undefined) sessions.set(sessionKey(active.job.wake), { id: active.sessionId, at: exited });
    appendFileSync(ledgerPath, `${JSON.stringify({
      id: active.runId,
      seat: active.job.runner.seat,
      record: active.job.wake.record,
      thread: active.job.wake.thread,
      temperature: active.temperature,
      pid: active.child.pid ?? null,
      started: new Date(active.started).toISOString(),
      exited: new Date(exited).toISOString(),
      code,
      signal,
      durationMs: exited - active.started,
      timedOut: active.timedOut,
      ...(active.sessionId === undefined ? {} : { sessionId: active.sessionId }),
      logDir: join(runsDir, active.runId),
      ...(error === undefined ? {} : { error: error.message }),
    })}\n`, { mode: 0o600 });
    activeBySeat.delete(active.job.runner.seat);
    workingChanged(active.job.wake.dir);
    drain(active.job.runner.seat);
  };

  const start = (job: Job): void => {
    const runId = id();
    const runDir = join(runsDir, runId);
    mkdirSync(runDir, { recursive: false, mode: 0o700 });
    const stdoutFd = openSync(join(runDir, "stdout.log"), "wx", 0o600);
    const stderrFd = openSync(join(runDir, "stderr.log"), "wx", 0o600);
    const cached = sessions.get(sessionKey(job.wake));
    const resume = job.runner.resumeArgv !== undefined && cached !== undefined && now() - cached.at <= job.runner.resumeWithinMs
      ? cached.id : null;
    // ASKED PER RUN, AND NEVER ALLOWED TO STOP A SUMMONS. A notebook is memory, not the answer
    // channel: if making one throws -- no custody, no keystore, a disk that refused -- the staff
    // still answers the question it was summoned for, with no notebook sentence in its briefing.
    let notebook: string | null = null;
    try { notebook = options.notebook?.(job.runner.seat) ?? null; }
    catch (error) {
      options.log?.(`notebook unavailable for ${job.runner.seat}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const argv = argvFor(job.runner, job.wake, resume, notebook);
    const started = now();
    let child: ChildLike;
    try {
      const invocation = job.runner.command === undefined ? argv : commandArgv(job.runner.command, argv.slice(1));
      child = spawn(invocation[0]!, invocation.slice(1), {
        ...(job.runner.command === undefined ? {} : { detached: true }),
        cwd: job.wake.dir,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        // Host environment, then the runner's own block (its account), then the wake facts LAST so
        // a runner env can never rename the seat or the record it was summoned for.
        env: {
          ...process.env,
          ...(job.runner.env ?? {}),
          ZETTEL_RECORDID: job.wake.recordId ?? "",
          ZETTEL_RECORD: job.wake.record,
          ZETTEL_SEAT: job.runner.seat,
          ZETTEL_FILE: job.wake.file,
          ZETTEL_SEQ: job.wake.seq === null ? "" : String(job.wake.seq),
          ZETTEL_THREAD: job.wake.thread,
        },
      });
    } catch (error) {
      closeSync(stdoutFd);
      closeSync(stderrFd);
      const thrown = error instanceof Error ? error : new Error(String(error));
      appendFileSync(ledgerPath, `${JSON.stringify({
        id: runId, seat: job.runner.seat, record: job.wake.record, thread: job.wake.thread,
        temperature: resume === null ? "cold" : "resume", pid: null,
        started: new Date(started).toISOString(), exited: new Date(now()).toISOString(), code: null,
        signal: null, durationMs: now() - started, timedOut: false, logDir: runDir, error: thrown.message,
      })}\n`, { mode: 0o600 });
      options.log?.(`agent ${job.runner.seat}: spawn failed: ${thrown.message}`);
      drain(job.runner.seat);
      return;
    }

    const active: Active = {
      job, child, runId, started, temperature: resume === null ? "cold" : "resume",
      stdoutFd, stderrFd, sessionId: undefined, stdoutTail: "", timedOut: false, finished: false,
      timer: undefined as unknown as NodeJS.Timeout,
    };
    active.timer = setTimeout(() => {
      if (active.finished || active.timedOut) return;
      active.timedOut = true;
      workingChanged(active.job.wake.dir);
      active.child.kill("SIGTERM");
      void Promise.resolve(options.onTimeout?.(active.job.wake)).catch((error: unknown) =>
        options.log?.(`agent ${active.job.runner.seat}: timeout receipt failed: ${String(error)}`));
      // A child that survives SIGTERM holds its seat until it closes or the butler stops — pending
      // wakes queue and no ledger row appears. Designed behavior; no SIGKILL without a ruling.
    }, job.runner.timeoutMs);
    active.timer.unref();
    activeBySeat.set(job.runner.seat, active);
    child.stdout.on("data", (chunk: Buffer | string) => { writeSync(stdoutFd, Buffer.from(chunk)); captureSession(active, chunk); });
    child.stderr.on("data", (chunk: Buffer | string) => { writeSync(stderrFd, Buffer.from(chunk)); });
    child.once("error", (error) => finish(active, null, null, error));
    child.once("close", (code, signal) => finish(active, code, signal));
    workingChanged(job.wake.dir);
  };

  return {
    usesDirectory(dir: string): boolean {
      return [...activeBySeat.values()].some(run => run.job.wake.dir === dir)
        || [...pendingBySeat.values()].some(jobs => [...jobs.values()].some(job => job.wake.dir === dir));
    },
    workingClaims(dir: string): readonly WorkingClaim[] {
      if (stopping) return [];
      return [...activeBySeat.values()]
        .filter(({ job, timedOut }) => job.wake.dir === dir && !timedOut)
        .map(({ job: { wake }, started }) => ({
          seat: wake.seat, thread: wake.thread, file: wake.file, since: started,
          ...(wake.branch === undefined ? {} : { branch: wake.branch }),
          ...(wake.reply === undefined ? {} : { reply: wake.reply }),
        }));
    },
    subscribeWorking(dir: string, listener: () => void): () => void {
      const listeners = workingListeners.get(dir) ?? new Set();
      listeners.add(listener);
      workingListeners.set(dir, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) workingListeners.delete(dir);
      };
    },
    summon(runner: SupervisorRunner, wake: AgentWake): void {
      if (stopping) return;
      const active = activeBySeat.get(runner.seat);
      if (active === undefined) { start({ runner, wake }); return; }
      if (active.job.wake.file === wake.file) return;
      let pending = pendingBySeat.get(runner.seat);
      if (pending === undefined) { pending = new Map(); pendingBySeat.set(runner.seat, pending); }
      pending.set(conversationKey(wake), { runner, wake });
    },
    running(): readonly { seat: string; pid: number | null; record: string; started: string }[] {
      return [...activeBySeat.values()].map(({ job, child, started }) => ({
        seat: job.runner.seat, pid: child.pid ?? null, record: job.wake.record,
        started: new Date(started).toISOString(),
      }));
    },
    stop(): void {
      stopping = true;
      pendingBySeat.clear();
      for (const dir of workingListeners.keys()) workingChanged(dir);
      for (const active of activeBySeat.values()) active.child.kill("SIGTERM");
    },
  };
};
