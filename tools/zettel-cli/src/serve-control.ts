import { setTimeout as delay } from "node:timers/promises";
import { discoveryPath, originOfRecord, readServer, type DiscoveryOpts } from "./discovery.ts";
import { handshake, mismatchMessage, type Handshake, type ServerFacts } from "./handshake.ts";
import { BUILD_SHA } from "./paths.ts";
import { displayRoot } from "./roots.ts";

// FINDING THE SERVER, AND ENDING IT — the two questions a long-lived detached process forces.
//
// `zettel serve` runs until something stops it, usually with nobody watching. So two things have
// to be answerable from any other terminal, days later: WHERE IS IT (`--status`) and MAKE IT STOP
// (`--stop`). Both start from the same two steps, which is why they live in one file: read the
// discovery note, then turn that HINT into a FACT with a handshake. Neither ever acts on the note
// alone.
//
// NOTHING HERE SIGNALS ANYTHING. There is no `process.kill` in this file and there must never be
// one. The rule the rest of this codebase already keeps -- a process signals only what it spawned,
// because a note's pid may have been recycled into somebody's editor an hour ago -- would become
// "except when stopping", and an exception is how a rule stops being one. `--stop` asks the server
// over HTTP instead: only a process that is really there can answer, and what answers stops
// itself. Where nothing answers, this REPORTS: it names the pid, and leaves the decision with the
// person, who can see their own machine and we cannot.

/** Where a running server accepts "stop". One string, one meaning; butler's serve.ts routes it. */
const STOP_PATH = "/.well-known/zettel/stop";

export interface ServeControlOpts extends DiscoveryOpts {
  /** Where the report goes. Injected so a test can read it without capturing stdout. */
  readonly log?: (line: string) => void;
  /** Per-request budget, for both the handshake and the stop itself. */
  readonly timeoutMs?: number;
  /** How long to wait for the stopped server to release its note. */
  readonly releaseMs?: number;
  readonly pollMs?: number;
}

export type StopOutcome =
  /** It answered, it stopped, and its note is gone. */
  | { readonly kind: "stopped"; readonly origin: string; readonly pid: number; readonly documents: number }
  /** No note at all: nothing claims to be running, so there is nothing to stop. */
  | { readonly kind: "none" }
  /** A note, and nothing usable at the address it names. Reported, never signalled. */
  | { readonly kind: "unreachable"; readonly origin: string; readonly pid: number }
  /** It answered the handshake and then refused to stop. Something is there; it is not obeying. */
  | { readonly kind: "refused"; readonly origin: string; readonly pid: number; readonly status: number }
  /** It acknowledged the stop and the note is still standing. */
  | { readonly kind: "still-noted"; readonly origin: string; readonly pid: number };

export type StatusOutcome =
  | { readonly kind: "running"; readonly origin: string; readonly facts: ServerFacts }
  | { readonly kind: "none" }
  | { readonly kind: "unreachable"; readonly origin: string; readonly pid: number };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * One line when the running host's build is not this install's, or null (spec § 7).
 *
 * Compared only when BOTH sides name real shas: a source-mode side has no build to be stale, and
 * "unknown" cannot be compared to anything — version.ts draws the same line for the CLI's own
 * nag. `-dirty` is stripped: the sha still names the commit, and dirtiness is version.ts's beat.
 */
export const staleBuildNag = (hostBuild: string | null, cliBuild: string = BUILD_SHA): string | null => {
  if (hostBuild === null) return null;
  const bare = (s: string): string => s.replace(/-dirty$/u, "");
  for (const s of [hostBuild, cliBuild]) if (s === "source" || s === "unknown") return null;
  if (bare(hostBuild) === bare(cliBuild)) return null;
  return `the running host is build ${hostBuild}; this install is ${cliBuild}. ` +
    `Restart it to serve the newer build: 'zettel serve install' (installed hosts — reinstall is the restart) ` +
    `or 'zettel serve --stop' and your next command starts a fresh one.`;
};

/**
 * Why a note did not turn into a fact, in words, for a person holding a terminal.
 *
 * A version mismatch gets `mismatchMessage` because that refusal already knows how to say the one
 * thing that matters about it: SOMETHING IS RUNNING THERE, we simply cannot speak to it. That
 * distinction is the whole reason the note survives both of these branches (see below).
 */
const why = (shake: Extract<Handshake, { ok: false }>, origin: string): string =>
  shake.reason === "version-mismatch" ? mismatchMessage(shake, origin) : shake.detail;

/**
 * THE NOTE IS LEFT EXACTLY AS IT WAS when nothing answers, and that is a decision, not an
 * oversight. Both alternatives were on the table; this one is written down so it is not silently
 * re-decided by whoever reads this next.
 *
 * The case for REMOVING it: `--stop` is the one verb whose entire purpose is "there should be no
 * server after this", and a note naming a dead address is the litter that purpose implies. Every
 * later command pays a doomed handshake before it gives up.
 *
 * The case for LEAVING it, which wins:
 *
 *  1. A FAILED HANDSHAKE IS NOT PROOF THAT NOTHING IS THERE. `version-mismatch` means a zettel
 *     server IS running and answering, in a protocol this build does not speak. Deleting that
 *     note strands a live server nobody can find -- the exact defect `releaseServer`'s pid-AND-
 *     epoch check exists to prevent, reintroduced from the other side.
 *  2. A NOTE IS RELEASED BY THE PROCESS THAT WROTE IT. That is the whole shape: `releaseServer`
 *     compares pid and epoch precisely so no other process may drop somebody's claim. `--stop`
 *     is another process. On the path that works, the note does disappear -- because the server
 *     released it, which is the only correct way for it to go.
 *  3. THE CORRECTION ALREADY HAS A HOME. A stale note costs exactly one refused connection, and
 *     the next `zettel serve` rewrites it (`replaceServer`, in serve-verb.ts) after making the
 *     same judgement with the same handshake. A second place deciding when a note is wrong is a
 *     second answer to that question.
 *
 * So this says out loud what it found and what it did not do, and hands the pid to the person.
 */
const reportUnreachable = (
  log: (line: string) => void,
  origin: string,
  pid: number,
  detail: string,
  opts: ServeControlOpts,
): void => {
  log(`no reachable zettel server: the note at ${discoveryPath(opts)} names ${origin} (pid ${pid}), and ${detail}`);
  log(
    `Nothing was stopped, and nothing was signalled — pid ${pid} is not this command's to kill, and ` +
    "that number may have been recycled into something else hours ago.",
  );
  log(
    "The note is left as it is: a handshake that fails does not prove nothing is there, and removing " +
    "the note of a server that IS running would strand it where nobody can find it. The next " +
    "`zettel serve` rewrites a note it can prove stale.",
  );
};

/**
 * Stop the server this machine's discovery note names.
 *
 * Never throws for "nothing to stop" and never throws for "nothing answered". Both are reports,
 * not failures: after either one, the thing the caller asked for -- no server running that we can
 * reach -- is true. A non-zero exit would make `zettel serve --stop` unusable in the one place it
 * is most useful, at the top of a script that does not care whether one was up.
 */
export const cmdServeStop = async (opts: ServeControlOpts = {}): Promise<StopOutcome> => {
  const log = opts.log ?? ((line: string) => console.log(line));
  const shakeOpts = opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs };

  const note = readServer(opts);
  if (note === null) {
    // A REFUSAL WITH NO DOOR IS A WALL — even a benign one. "Nothing is running" is the answer to
    // a different question than the one most people are about to ask next.
    log(`no zettel server is running: there is no note at ${discoveryPath(opts)}, so there is nothing to stop.`);
    log("Nothing was signalled. If you meant to start one, that is `zettel serve`.");
    return { kind: "none" };
  }

  const origin = originOfRecord(note);
  const shake = await handshake(origin, shakeOpts);
  if (!shake.ok) {
    reportUnreachable(log, origin, note.pid, why(shake, origin), opts);
    return { kind: "unreachable", origin, pid: note.pid };
  }

  // What it was doing, read BEFORE it stops: afterwards there is nobody to ask, and "stopped a
  // server" without saying what it was serving is a receipt for an act nobody can check.
  const { pid, documents, epoch } = shake.facts;

  let res: Response;
  try {
    res = await fetch(`${origin}${STOP_PATH}`, {
      method: "POST",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
  } catch (error) {
    // It shook hands and then dropped the stop. That is not "no server" -- something is there.
    log(`the zettel server at ${origin} (pid ${pid}) answered the handshake and then did not answer the stop: ${error instanceof Error ? error.message : String(error)}`);
    log("Nothing was signalled.");
    return { kind: "refused", origin, pid, status: 0 };
  }
  await res.body?.cancel().catch(() => {});
  if (res.status !== 200) {
    log(`the zettel server at ${origin} (pid ${pid}) refused to stop: HTTP ${res.status} at ${STOP_PATH}.`);
    log("Nothing was signalled. That build may predate `--stop`; stopping it is then yours to do.");
    return { kind: "refused", origin, pid, status: res.status };
  }

  // WAIT ON THE NOTE, NOT ON THE ACKNOWLEDGEMENT. The 200 says the request was heard; the note
  // going away says the server actually finished -- released its claim and let go of the port.
  // Those are different facts, and only the second one makes "you may start another" true.
  //
  // Gone OR renamed: a note whose epoch is no longer the stopped server's is somebody else's
  // claim, which that server would (correctly) never remove. Comparing against the epoch we just
  // shook hands with rather than the one the file had makes both cases one condition.
  const released = async (): Promise<boolean> => {
    const deadline = Date.now() + (opts.releaseMs ?? 5000);
    for (;;) {
      const standing = readServer(opts);
      if (standing === null || standing.epoch !== epoch) return true;
      if (Date.now() >= deadline) return false;
      await delay(opts.pollMs ?? 25);
    }
  };
  if (!(await released())) {
    log(`the zettel server at ${origin} (pid ${pid}) acknowledged the stop, and its note at ${discoveryPath(opts)} is still there.`);
    log("Nothing was signalled. Check whether that process is still running before starting another.");
    return { kind: "still-noted", origin, pid };
  }

  log(`stopped the zettel server at ${origin} (pid ${pid}), which was serving ${plural(documents.length, "document")}.`);
  log("Its note is released; the next command that needs a server will start a new one.");
  return { kind: "stopped", origin, pid, documents: documents.length };
};

/**
 * Say what is running, if anything.
 *
 * Absence is an ANSWER here, not an error -- so it prints and exits 0, and it names the way out.
 * A status command that refuses when there is nothing to report tells you the same thing twice
 * and gives you nowhere to go.
 */
export const cmdServeStatus = async (opts: ServeControlOpts = {}): Promise<StatusOutcome> => {
  const log = opts.log ?? ((line: string) => console.log(line));
  const shakeOpts = opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs };

  const note = readServer(opts);
  if (note === null) {
    log(`no zettel server is running: there is no note at ${discoveryPath(opts)}.`);
    log("Start one with `zettel serve` — or just run a command that needs one, which starts it for you.");
    return { kind: "none" };
  }

  const origin = originOfRecord(note);
  const shake = await handshake(origin, shakeOpts);
  if (!shake.ok) {
    reportUnreachable(log, origin, note.pid, why(shake, origin), opts);
    return { kind: "unreachable", origin, pid: note.pid };
  }

  // EVERY FACT FROM THE HANDSHAKE, none from the note. The note is what somebody wrote down; this
  // is what the server just said. Where they disagree the note is the wrong one, and printing it
  // would be reporting a stale port as the address to open.
  const { facts } = shake;
  log(`zettel is serving ${origin} — pid ${facts.pid}, protocol ${facts.protocol}`);
  log(`  build     ${facts.build ?? "(the host did not say — its build predates 0.49.0)"}`);
  if (facts.startedAt !== null) log(`  started   ${facts.startedAt}`);
  const nag = staleBuildNag(facts.build);
  if (nag !== null) log(nag);
  if (facts.documents.length === 0) {
    // The same statement the banner makes, for the same reason: a blank list reads as broken.
    log(`  no documents yet under ${facts.roots.join(", ")}`);
  } else {
    for (const name of facts.documents) log(`  ${name}  ${origin}/${name}/`);
  }
  // SAID OUT LOUD, in the one command whose job is "what is this server doing". A shelf that is
  // short for a reason must say the reason here, or the person is left comparing a list against
  // their memory.
  if (facts.rootsProblem !== null) {
    log(`  ! your roots file could not be read — ${facts.rootsProblem}`);
    log("    the documents above are the last ones this server could see");
  }
  for (const t of facts.unreachableRoots) {
    log(`  ! ${displayRoot(t.root)} could not be read — ${t.reason}`);
  }
  // A BINDING THAT STOPPED WORKING HAS TO BE VISIBLE HERE. Six of them pointed at expired demo
  // tunnels on 2026-09-21 and nothing said so, because the only evidence was in a log. Dormant
  // and merely-failing are printed differently: one needs a person, the other is retrying itself.
  for (const t of facts.syncTrouble ?? []) {
    log(t.dormant
      ? `  ! sync for ${t.recordId} is dormant — ${t.reason}`
      : `  ! sync for ${t.recordId} could not reach its relay (${t.consecutiveFailures} attempts) — ${t.reason}`);
  }
  log("Stop it with `zettel serve --stop`.");
  return { kind: "running", origin, facts };
};
