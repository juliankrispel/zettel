import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import type { CliStep, Scenario } from "./characterization-scenarios.ts";

// Task 2 (slice two): run + normalize + compare, for the twelve-verb characterization corpus.
// Idioms cribbed from test/builder-is-the-only-refuser.test.ts and test/doors-converge.test.ts
// (execFileSync CLI invocation, temp record dirs, meta.time/staleness stripping).
//
// ---- WHY spawnSync, not execFileSync, for the measured act/seed steps ----------------------
// The brief's Step 3 sketch says "run each step via execFileSync ... with refusals caught
// (non-zero exit captured, not thrown)". Verified empirically before trusting it (the same
// discipline doors-converge.test.ts's own header applies to a brief's literal regex): on a
// SUCCESSFUL execFileSync call, stderr is piped internally but NEVER exposed -- not returned,
// not inherited, not recoverable. Only a THROWN (non-zero exit) call carries `.stderr` on the
// Error object. Every CLI invocation here writes at least the staleness-warning line to stderr
// on success too (see version.ts's stalenessWarning(), invoked unconditionally before dispatch),
// and several success receipts add MORE stderr (`warnSurvivors`'s "NOT REMOVED:" lines can fire
// on a REMOVE that still exits 0). execFileSync would silently lose all of that for every
// success-path capture -- a defect that would only show up once two builds' stderr genuinely
// diverged, which is exactly the case this harness exists to catch. `spawnSync` returns
// `{ status, stdout, stderr }` uniformly regardless of exit code, with no throw and no lost
// stream, so it is used for every measured step (seed AND act) instead.
//
// ---- token resolution: how a scenario references a handle it cannot type literally -----------
// Handles are minted at run time, so `CliStep.args` cannot spell one. `runScenario` recognises
// four token forms in an arg (compared for an EXACT full-string match, never a substring, so
// ordinary prose text is never at risk):
//   $BLOCK:<n>    the n-th (0-based) row of `read <dir> --handles --json`, taken fresh AT THE
//                 MOMENT this step runs (a plain background `read`, not part of the capture).
//   $THREAD:<n>   the n-th `thread=` handle in `read <dir> --comments`'s output, same freshness.
//   $REPLY:<n>    the n-th `reply=` handle in the same reading.
//   $SEEDFILE:<n> the ONE new txn filename seed step n minted (tracked directly from this
//                 harness's own before/after txns/ diff while replaying the seed -- never
//                 re-derived from output text). Used for `answer`'s wake-file scenario, where
//                 the argument IS a txn filename, not a handle at all.
//   $MINTED:<n>   the ONE new BLOCK HANDLE that appeared after seed step n ran, cached AT THAT
//                 MOMENT (a `read --handles --json` diff taken right after step n, not a fresh
//                 read at use time). This is what a scenario needs when an EARLIER step's own
//                 handle must survive a LATER step that removes or otherwise invalidates it --
//                 `remove/refuse-liveness-blocked` is the one scenario that needs this: the
//                 handle a second seat's removal attempt names must still be the handle from
//                 BEFORE the first seat's own remove ran, not whatever (if anything) a fresh
//                 read would show afterwards.
// All of these reads run against whichever arg in the SAME step already ends in ".zettel" (every
// step's own record directory), so no separate "which dir" field is needed. None of these
// resolution reads are measured -- they never touch the returned Capture.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const NODE_ARGS = ["--import", TSX_LOADER, CLI_ENTRY] as const;

const seatEnv = (seat: string): NodeJS.ProcessEnv => ({ ...process.env, ZETTEL_AGENT: seat });

export interface Capture {
  readonly stdout: string;
  readonly stderr: string; // after the staleness strip
  readonly exit: number;
  readonly txns: readonly { readonly name: string; readonly body: string }[]; // act's new files, sorted by name; body = canonical JSON with meta.time removed
  readonly doors: readonly string[]; // meta.door per txn, write order (from envelope seq)
  readonly normalized: { readonly times: number; readonly stalenessLines: number }; // Pin 1
}

// ---- Pin 1: the two normalizers, each ACCOUNTED (counts what it removed) --------------------

const STALENESS_PATTERNS: readonly RegExp[] = [
  /^zettel: this binary is /,
  /^zettel: running [0-9a-f]+, checkout /,
];

export const normalizeStderr = (raw: string): { readonly text: string; readonly stripped: number } => {
  let stripped = 0;
  const kept = raw.split("\n").filter((line) => {
    if (STALENESS_PATTERNS.some((re) => re.test(line))) {
      stripped++;
      return false;
    }
    return true;
  });
  return { text: kept.join("\n"), stripped };
};

export const normalizeTxnBody = (body: string): { readonly body: string; readonly times: number } => {
  const parsed = JSON.parse(body) as { meta?: Record<string, unknown> };
  let times = 0;
  if (parsed.meta !== undefined && Object.prototype.hasOwnProperty.call(parsed.meta, "time")) {
    delete parsed.meta["time"];
    times = 1;
  }
  return { body: JSON.stringify(parsed), times };
};

// ---- the temp-root leak check -----------------------------------------------------------------
//
// Scenarios are authored with RELATIVE record paths precisely so a capture never contains the
// mkdtemp root -- a leak means a scenario typed an absolute path (or the CLI itself resolved one
// into a receipt), and either way the resulting golden would be un-replayable against any OTHER
// temp root, which is every future run. Exported (beyond the three pinned interfaces) so the
// "path hygiene" gate below can exercise this exact logic directly, deterministically, without
// having to first discover a real CLI code path that leaks a root nobody can predict ahead of
// calling `runScenario` (the mkdtemp name is only known once `runScenario` itself creates it).
export const assertNoLeak = (root: string, capture: Capture): void => {
  const haystacks = [capture.stdout, capture.stderr, ...capture.txns.map((t) => t.body)];
  if (haystacks.some((s) => s.includes(root))) {
    throw new Error("characterization: capture leaks the temp root");
  }
};

// ---- running one step -------------------------------------------------------------------------

interface StepResult { readonly stdout: string; readonly stderr: string; readonly exit: number }

const runStep = (root: string, args: readonly string[], seat: string, input?: string): StepResult => {
  const result = spawnSync("node", [...NODE_ARGS, ...args], {
    cwd: root,
    env: seatEnv(seat),
    stdio: "pipe",
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) throw result.error;
  return {
    stdout: (result.stdout ?? Buffer.alloc(0)).toString(),
    stderr: (result.stderr ?? Buffer.alloc(0)).toString(),
    exit: result.status ?? 1,
  };
};

const writeStepFiles = (root: string, files: Readonly<Record<string, string>> | undefined): void => {
  if (!files) return;
  for (const [path, base64] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, Buffer.from(base64, "base64"));
  }
};

// RECURSIVE, not a flat readdir: a seat name may itself contain a `/` (every agent seat in
// this repo is namespaced -- `cc/agent`, `advisor/claude`, ...), and the txn filename grammar
// (`<agent>.<range>.json`) turns that into a REAL nested directory on disk (`txns/cc/agent.0-4
// .json`), not an escaped literal. A flat `readdirSync` silently misses every file minted by a
// namespaced seat -- measured empirically while building this harness: `reply/success-mention`
// (seat `cc/agent`) captured zero new files and an empty `doors` array despite the CLI itself
// reporting success, because the file that WAS written sat one directory level down. Filtering
// on `.endsWith(".json")` after the recursive listing is what excludes the bare `cc` directory
// entry recursive `readdirSync` also reports.
const txnFilesIn = (recordDir: string): readonly string[] => {
  try {
    return (readdirSync(join(recordDir, "txns"), { recursive: true }) as string[])
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
};

interface Envelope { readonly seq: number; readonly meta: { readonly door?: string } }

const readEnvelope = (recordDir: string, file: string): Envelope =>
  JSON.parse(readFileSync(join(recordDir, "txns", file), "utf8")) as Envelope;

// Every step's own args already carry its record directory as an ordinary positional -- this is
// the one place that convention is leaned on, so every scenario author can rely on it: the
// directory a step touches is whichever of its args ends in ".zettel", EXCEPT `init`'s own
// name-correction scenario, which types the name WITHOUT the suffix on purpose (that is the one
// thing it is testing) and gets it appended the same way `recordDirName` (src/shelf.ts) does in
// the ordinary, unrefused case.
const recordDirOf = (args: readonly string[]): string => {
  const literal = args.find((a) => a.endsWith(".zettel"));
  if (literal !== undefined) return literal;
  if (args[0] === "init" && args[1] !== undefined) return `${args[1]}.zettel`;
  throw new Error(`characterization: cannot determine the record directory from args ${JSON.stringify(args)}`);
};

// ---- token resolution ---------------------------------------------------------------------

const TOKEN_RE = /^\$(BLOCK|THREAD|REPLY|SEEDFILE|MINTED):(\d+)$/;

const runRead = (root: string, dir: string, args: readonly string[]): string =>
  execFileSync("node", [...NODE_ARGS, "read", dir, ...args], {
    cwd: root,
    env: seatEnv("julian"), // reads attribute nothing; the seat is immaterial
    stdio: "pipe",
  }).toString();

const resolveBlockHandles = (root: string, dir: string): readonly string[] => {
  try {
    return runRead(root, dir, ["--handles", "--json"]).trim().split("\n").filter(Boolean)
      .map((line) => (JSON.parse(line) as { handle: string }).handle);
  } catch {
    return []; // the record does not exist yet (e.g. a step run before its own `init`)
  }
};

const resolveThreadsAndReplies = (
  root: string, dir: string,
): { readonly threads: readonly string[]; readonly replies: readonly string[] } => {
  const out = runRead(root, dir, ["--comments"]);
  return {
    threads: [...out.matchAll(/\bthread=(\S+)/g)].map((m) => m[1]!),
    replies: [...out.matchAll(/\breply=(\S+)/g)].map((m) => m[1]!),
  };
};

interface SeedCaches {
  readonly files: readonly (readonly string[])[]; // seedFiles[i] = new txn files after seed step i
  readonly minted: readonly (readonly string[])[]; // seedMinted[i] = new block handles after seed step i
}

const resolveToken = (root: string, dir: string, caches: SeedCaches, token: string): string => {
  const m = TOKEN_RE.exec(token);
  if (!m) return token;
  const kind = m[1]!;
  const n = Number(m[2]!);
  if (kind === "BLOCK") {
    const handles = resolveBlockHandles(root, dir);
    const handle = handles[n];
    if (handle === undefined) throw new Error(`characterization: $BLOCK:${n} out of range (${handles.length} blocks)`);
    return handle;
  }
  if (kind === "THREAD" || kind === "REPLY") {
    const { threads, replies } = resolveThreadsAndReplies(root, dir);
    const list = kind === "THREAD" ? threads : replies;
    const handle = list[n];
    if (handle === undefined) {
      throw new Error(`characterization: $${kind}:${n} out of range (${list.length} ${kind.toLowerCase()}s)`);
    }
    return handle;
  }
  if (kind === "SEEDFILE") {
    const files = caches.files[n];
    if (files === undefined) throw new Error(`characterization: $SEEDFILE:${n} refers to a seed step that does not exist`);
    if (files.length !== 1) {
      throw new Error(`characterization: $SEEDFILE:${n} needs exactly one new txn file, seed step wrote ${files.length}`);
    }
    return files[0]!;
  }
  // MINTED
  const minted = caches.minted[n];
  if (minted === undefined) throw new Error(`characterization: $MINTED:${n} refers to a seed step that does not exist`);
  if (minted.length !== 1) {
    throw new Error(`characterization: $MINTED:${n} needs exactly one new block handle, seed step minted ${minted.length}`);
  }
  return minted[0]!;
};

const resolveArgs = (root: string, caches: SeedCaches, args: readonly string[]): readonly string[] => {
  if (!args.some((a) => TOKEN_RE.test(a))) return args;
  const dir = recordDirOf(args);
  return args.map((a) => resolveToken(root, dir, caches, a));
};

// ---- runScenario --------------------------------------------------------------------------

export const runScenario = (s: Scenario): Capture => {
  const root = mkdtempSync(join(tmpdir(), "zettel-char-"));

  const seedFiles: string[][] = [];
  const seedMinted: string[][] = [];
  const caches = (): SeedCaches => ({ files: seedFiles, minted: seedMinted });

  s.seed.forEach((step: CliStep, i: number) => {
    writeStepFiles(root, step.files);
    const dir = recordDirOf(step.args);
    const full = join(root, dir);
    const beforeFiles = new Set(txnFilesIn(full));
    const beforeBlocks = new Set(resolveBlockHandles(root, dir));
    const resolved = resolveArgs(root, caches(), step.args);
    const result = runStep(root, resolved, step.seat, step.input);
    if (result.exit !== 0) {
      throw new Error(
        `characterization: seed step ${i} of ${s.verb}/${s.name} failed (exit ${result.exit}) for ` +
        `${JSON.stringify(resolved)}: ${result.stderr}`,
      );
    }
    const afterFiles = txnFilesIn(full);
    seedFiles.push(afterFiles.filter((f) => !beforeFiles.has(f)));
    const afterBlocks = resolveBlockHandles(root, dir);
    seedMinted.push(afterBlocks.filter((h) => !beforeBlocks.has(h)));
  });

  writeStepFiles(root, s.act.files);
  const actDir = recordDirOf(s.act.args);
  const actFull = join(root, actDir);
  const beforeActFiles = new Set(txnFilesIn(actFull));
  const resolvedAct = resolveArgs(root, caches(), s.act.args);
  const result = runStep(root, resolvedAct, s.act.seat, s.act.input);
  const afterActFiles = txnFilesIn(actFull);
  const newFiles = afterActFiles.filter((f) => !beforeActFiles.has(f));

  const withNormalized = newFiles.map((f) => {
    const raw = readFileSync(join(actFull, "txns", f), "utf8");
    const { body, times } = normalizeTxnBody(raw);
    return { name: f, body, times };
  });

  const withSeq = newFiles
    .map((f) => ({ file: f, env: readEnvelope(actFull, f) }))
    .sort((a, b) => a.env.seq - b.env.seq);
  const doors = withSeq.map(({ env }) => env.meta.door ?? "");

  const { text: stderrText, stripped } = normalizeStderr(result.stderr);

  const capture: Capture = {
    stdout: result.stdout,
    stderr: stderrText,
    exit: result.exit,
    txns: [...withNormalized].sort((a, b) => a.name.localeCompare(b.name)).map(({ name, body }) => ({ name, body })),
    doors,
    normalized: {
      times: withNormalized.reduce((n, t) => n + t.times, 0),
      stalenessLines: stripped,
    },
  };

  assertNoLeak(root, capture);
  return capture;
};

// ---- compareCaptures ----------------------------------------------------------------------

// Node's `assert.deepEqual` over the whole object compares every field, INCLUDING `normalized`
// -- the Pin 1 accounting assertion: a replay that strips a different count than the golden
// (even when the resulting TEXT happens to match) reds here, because the two objects differ on
// `normalized.stalenessLines`/`normalized.times` even where `stdout`/`stderr`/`txns` agree.
export const compareCaptures = (golden: Capture, replay: Capture, label: string): void => {
  assert.deepEqual(replay, golden, label);
};
