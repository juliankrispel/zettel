import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { defaultStateDir, discoveryPath, originOfRecord, readServer } from "./discovery.ts";
import { handshake, mismatchMessage, type Handshake, type ServerFacts } from "./handshake.ts";
import { cliEntry, spawnArgsFor } from "./paths.ts";
import { readRoots } from "./roots.ts";
import { defaultConfigDir } from "./seat.ts";
import { resolveServer, sourceLabel } from "./server-address.ts";

// THE PRECEDENCE CHAIN, WRITTEN ONCE.
//
//     --server <origin>  →  ZETTEL_SERVER  →  the discovery file  →  start one
//
// Five verbs need a server. Five copies of this order would be five chances to disagree about
// which address wins, and a disagreement here does not look like a bug -- it looks like the tool
// talking to the wrong document. So it is written here, and cited from there.
//
// THE FALLTHROUGH RULE IS NOT UNIFORM, AND THE DIFFERENCE IS THE WHOLE POINT.
//
// `--server` and `ZETTEL_SERVER` are STATEMENTS OF INTENT. They fall through only on ABSENCE: if
// one is set and the handshake fails, this REFUSES and names both the address and what went wrong.
// Quietly ignoring an address someone typed and connecting somewhere else is how you end up
// reading a document on a server you did not mean -- and the symptom (stale text, a missing
// thread) never points back at the cause.
//
// The DISCOVERY FILE is a CACHE, not an instruction. Absent, pointing at nothing, pointing at a
// stranger, pointing at a build that speaks another protocol -- all four are ONE answer, "no
// server", and one remedy, "start one". A caller cannot act differently on them, so keeping them
// apart here would only invite somebody to try. The stale note is not deleted here and the pid in
// it is never signalled: the spawned `zettel serve` rewrites the file when its own handshake fails
// (see serve-verb.ts), which is the single place that correction belongs.

/** Which of the four routes produced the origin. The banner says this out loud. */
export type Found = "--server" | "ZETTEL_SERVER" | "discovered" | "spawned";

export interface Ensured {
  readonly origin: string;
  readonly how: Found;
  /** From a COMPLETED handshake, never from the file: every Ensured has been talked to. */
  readonly facts: ServerFacts;
}

export interface EnsureOpts {
  /** Injected in tests so no run reads the developer's real ~/.local/state/zettel. */
  readonly stateDir?: string | null;
  /** Read for ZETTEL_SERVER, and handed to the spawned server so it sees the same config. */
  readonly env?: NodeJS.ProcessEnv;
  /** Per-handshake budget. */
  readonly timeoutMs?: number;
  /** How long to wait for a server to appear and answer after starting one. */
  readonly spawnTimeoutMs?: number;
  readonly pollMs?: number;
  /**
   * How a server gets started. Real callers never pass this; tests pass one that starts a server
   * in-process, so the fallthrough decision can be gated without a second node boot per case.
   */
  readonly spawn?: () => void;
}

const DEFAULT_SPAWN_TIMEOUT_MS = 20_000;
const DEFAULT_POLL_MS = 100;

/** What went wrong, in words, for an address somebody actually named. */
const explain = (shake: Extract<Handshake, { ok: false }>, origin: string): string =>
  shake.reason === "version-mismatch"
    ? mismatchMessage(shake, origin)
    : `${shake.detail}. Refusing rather than connecting somewhere else: an address you name is a ` +
      "statement of intent, and silently ignoring it would talk to a server you did not mean. " +
      "Start one with 'zettel serve', or drop the address and let this command find one.";

/**
 * Start a detached `zettel serve` that OUTLIVES this invocation.
 *
 * Detached with stdio ignored and unref'd, all three for the same reason: the CLI command that
 * happened to be first must not become the owner of everybody else's server. It exits when its
 * work is done and the server stays.
 */
const spawnServer = (env: NodeJS.ProcessEnv): void => {
  // Background starts are invisible plumbing, not a request for a tab. Only a person who runs
  // `zettel serve` explicitly gets the Newsprint shelf opened for them.
  const child = spawn(process.execPath, [...spawnArgsFor(cliEntry()), "serve", "--no-browser"], {
    detached: true,
    stdio: "ignore",
    env,
  });
  child.unref();
};

/**
 * The address of a server that has ANSWERED -- found, or started.
 *
 * @param flag whatever `--server` carried, or undefined.
 */
export const ensureServer = async (flag: string | undefined, opts: EnsureOpts = {}): Promise<Ensured> => {
  const env = opts.env ?? process.env;
  // One env story: a caller that redirects the environment redirects the state dir with it, rather
  // than reading one person's discovery file while the server it starts writes another's.
  const discovery = { stateDir: opts.stateDir ?? defaultStateDir(env) };
  const shakeOpts = opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs };

  // 1 & 2 -- an address somebody named. `resolveServer` refuses a malformed one before we get here.
  const named = resolveServer(flag ?? null, env);
  if (named !== null) {
    const shake = await handshake(named.origin, shakeOpts);
    if (shake.ok) {
      return {
        origin: named.origin,
        how: named.source === "flag" ? "--server" : "ZETTEL_SERVER",
        facts: shake.facts,
      };
    }
    // No `zettel: ` prefix: index.ts's top-level handler adds one, and two reads as a stutter.
    throw new Error(`${sourceLabel(named.source)} names ${named.origin}, and ${explain(shake, named.origin)}`);
  }

  // 3 -- the hint. Every way of failing is the same failure.
  const hint = readServer(discovery);
  if (hint !== null) {
    const origin = originOfRecord(hint);
    const shake = await handshake(origin, shakeOpts);
    if (shake.ok) return { origin, how: "discovered", facts: shake.facts };
  }

  // 4a -- THE ONE FAILURE WE CAN NAME BEFORE PAYING FOR IT.
  //
  // A spawned server is detached with its output discarded, so when it refuses, this side sees
  // only silence and reports it 20 seconds later as "nothing answered" -- true, useless, and the
  // slowest possible way to learn that no folders are configured. That is not a rare case; it is
  // what EVERY first run looks like. Measured on a cold walk: `zettel edit` on a fresh machine
  // waited the full timeout and then named the state file, which is not where the problem was.
  //
  // Checked HERE rather than left to the child because this is the only side that can answer
  // quickly, and the remedy is the same one `zettel serve` would print -- the refusal a person
  // needs is the one they can act on, not the one that is easiest to detect.
  if (readRoots({ configDir: defaultConfigDir(env) }).length === 0) {
    throw new Error(
      "no folders are configured, so a server would have nothing to serve and refuses to start. " +
      "Run 'zettel roots add <dir>' with the folder your documents live in, then try again.",
    );
  }

  // 4 -- start one, then WAIT ON THE FILE rather than on the child.
  //
  // Polling the file is slower than reading the child's stdout and it is the right thing: a server
  // somebody started in another terminal is found by exactly this path, and one code path that
  // works for both beats a faster one that works for the case we happen to be in. It is also what
  // makes LOSING THE SPAWN RACE harmless -- when two invocations start at once, one child claims
  // the file and the other refuses and exits, and both parents find the winner's address here.
  (opts.spawn ?? (() => spawnServer(env)))();

  const waitMs = opts.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + waitMs;
  for (;;) {
    const started = readServer(discovery);
    if (started !== null) {
      const origin = originOfRecord(started);
      // Only a COMPLETED handshake ends the wait. A file that is still the stale one, or a server
      // still coming up, is simply not an answer yet -- and the server we started will rewrite a
      // stale note itself.
      const shake = await handshake(origin, shakeOpts);
      if (shake.ok) return { origin, how: "spawned", facts: shake.facts };
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `started a server and waited ${waitMs}ms for it to answer, and nothing did. ` +
        `Nothing wrote a usable address to ${discoveryPath(discovery)}. ` +
        "Run 'zettel serve' in a terminal to see why it will not start.",
      );
    }
    await delay(pollMs);
  }
};
