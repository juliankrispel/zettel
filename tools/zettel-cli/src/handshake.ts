import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";

// TURNING A HINT INTO A FACT.
//
// The discovery file says where a server is. It is written by whoever won a race to start one, and
// it is never rewritten when that process dies, so by the time anybody reads it the port may hold
// a dead pid's successor, somebody else's dev server, or a `zettel` from before a wire change.
// **Never read the present through a reference captured in the past.** This module is where the
// captured reference is re-derived, and it is the only thing standing between a stale file and a
// client that talks confidently to a stranger.
//
// ONE NUMBER, ONE DEFINITION -- imported from the server's own module rather than copied here. A
// second copy would drift, and drift is exactly what this file exists to catch; a handshake
// comparing a number against a duplicate of itself proves nothing.
//
// THREE FAILURES, KEPT APART. Callers may treat all three as "no server" when deciding whether to
// fall through and start one -- that is their policy and it belongs to them. What must not happen
// is the DISTINCTION being lost before they get it: "nothing is listening" and "something is
// listening and it is not us" send a person to different places, and a version mismatch has to be
// able to say what it saw or its refusal has nothing to name.

/** What a server says about itself. Every field is checked before any of it is believed. */
export interface ServerFacts {
  readonly protocol: number;
  readonly epoch: string;
  readonly pid: number;
  readonly roots: readonly string[];
  readonly documents: readonly string[];
  readonly unreachableRoots: readonly { readonly root: string; readonly reason: string }[];
  /**
   * Sync bindings the host says are failing. Optional BY DESIGN: undefined means "this host did
   * not say" (it predates the field, or runs no sync), which is not the same as "all is well".
   */
  readonly syncTrouble?: readonly {
    readonly recordId: string; readonly dormant: boolean;
    readonly reason: string; readonly consecutiveFailures: number;
  }[];
  readonly rootsProblem: string | null;
  /** The host's build stamp, or null: the host did not say (a build that predates § 7). */
  readonly build: string | null;
  /** Additive protocol-5 fields; undefined means an older host did not say. */
  readonly version?: string;
  readonly seat?: string | null;
  readonly startedAt: string | null;
}

export type Handshake =
  | { readonly ok: true; readonly facts: ServerFacts }
  /** Nothing answered: refused connection, DNS, a socket that never replied. */
  | { readonly ok: false; readonly reason: "unreachable"; readonly detail: string }
  /** Something answered, and it was not us. */
  | { readonly ok: false; readonly reason: "not-a-zettel-server"; readonly detail: string }
  /**
   * It is a zettel server, speaking a protocol this build does not know.
   *
   * `pid` is optional because it is READ FROM A BODY THIS CLIENT CANNOT VALIDATE -- a different
   * protocol is free to have a different shape, which is the whole meaning of the mismatch. Where
   * the peer did name its pid, the refusal can name the process to act on; where it did not, the
   * refusal says so rather than inventing one.
   */
  | {
      readonly ok: false;
      readonly reason: "version-mismatch";
      readonly theirs: number;
      readonly ours: number;
      readonly pid?: number;
    };

/** The mismatch alone, spelled so `mismatchMessage` can reach `theirs` without a narrowing dance. */
export type VersionMismatch = Extract<Handshake, { reason: "version-mismatch" }>;

/** Where every server answers the one question that identifies it. See butler's serve.ts for why. */
const WELL_KNOWN = "/.well-known/zettel";

const DEFAULT_TIMEOUT_MS = 2000;

const notUs = (detail: string): Handshake => ({ ok: false, reason: "not-a-zettel-server", detail });
const nothingThere = (detail: string): Handshake => ({ ok: false, reason: "unreachable", detail });

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isTroubleArray = (
  v: unknown,
): v is { root: string; reason: string }[] =>
  Array.isArray(v) && v.every((t) =>
    typeof t === "object" && t !== null &&
    typeof (t as { root?: unknown }).root === "string" &&
    typeof (t as { reason?: unknown }).reason === "string");

/**
 * Read the optional `syncTrouble` field, or undefined if the host did not say — or said something
 * malformed. A DIAGNOSTIC FIELD NEVER FAILS A HANDSHAKE: refusing to talk to a server because its
 * advisory list is the wrong shape would turn a reporting nicety into an outage, so a bad value is
 * dropped here rather than escalated the way a missing required field is.
 */
const parseSyncTrouble = (v: unknown): readonly {
  readonly recordId: string; readonly dormant: boolean;
  readonly reason: string; readonly consecutiveFailures: number;
}[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const ok = v.every((t) =>
    typeof t === "object" && t !== null &&
    typeof (t as { recordId?: unknown }).recordId === "string" &&
    typeof (t as { dormant?: unknown }).dormant === "boolean" &&
    typeof (t as { reason?: unknown }).reason === "string" &&
    typeof (t as { consecutiveFailures?: unknown }).consecutiveFailures === "number");
  return ok ? v as readonly { recordId: string; dormant: boolean; reason: string; consecutiveFailures: number }[] : undefined;
};

/**
 * Ask a server who it is.
 *
 * The timeout is SHORT and it is not a nicety: this call sits in front of every verb, and a socket
 * that accepts a connection and never answers would otherwise hang the CLI forever -- the failure
 * that looks like the tool being broken rather than a server being wrong.
 */
export const handshake = async (
  origin: string,
  opts: { readonly timeoutMs?: number } = {},
): Promise<Handshake> => {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Kept as a value, not just passed: after a failure it is the only thing that can tell a timeout
  // (we gave up -- unreachable) from a body that would not parse (they answered nonsense).
  const signal = AbortSignal.timeout(timeoutMs);
  const url = `${origin.replace(/\/+$/u, "")}${WELL_KNOWN}`;

  let res: Response;
  try {
    res = await fetch(url, { signal, headers: { accept: "application/json" } });
  } catch (error) {
    return nothingThere(
      signal.aborted
        ? `no answer from ${origin} within ${timeoutMs}ms`
        : `could not reach ${origin}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return notUs(`${origin} answered HTTP ${res.status} at ${WELL_KNOWN}`);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (error) {
    if (signal.aborted) return nothingThere(`${origin} began answering and stopped within ${timeoutMs}ms`);
    return notUs(`${origin} answered ${WELL_KNOWN} with something that is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return notUs(`${origin} answered ${WELL_KNOWN} with JSON that is not an object`);
  }
  const said = body as Record<string, unknown>;

  // THE PROTOCOL IS JUDGED FIRST, and the order is load-bearing. A protocol this build does not
  // know is free to carry fields this build cannot validate -- that is what a version change is.
  // Checking the shape first would file every genuine mismatch as "not a zettel server", and the
  // refusal that names both versions would be unreachable code.
  const theirs = said["protocol"];
  if (typeof theirs !== "number" || !Number.isInteger(theirs)) {
    return notUs(`${origin} answered ${WELL_KNOWN} without an integer "protocol" field`);
  }
  if (theirs !== PROTOCOL_VERSION) {
    const pid = said["pid"];
    return {
      ok: false, reason: "version-mismatch", theirs, ours: PROTOCOL_VERSION,
      ...(typeof pid === "number" && Number.isInteger(pid) ? { pid } : {}),
    };
  }

  // Same protocol: now the shape is ours to insist on, field by field, each named in its own
  // refusal. Absence refuses; it never substitutes -- a missing `documents` must not become an
  // empty shelf, which would report "your document is not here" about a server that never said so.
  const { epoch, pid, roots, documents, unreachableRoots, rootsProblem } = said;
  const syncTrouble = parseSyncTrouble((said as Record<string, unknown>)["syncTrouble"]);
  if (typeof epoch !== "string" || epoch === "") return notUs(`${origin} answered without an "epoch"`);
  if (typeof pid !== "number" || !Number.isInteger(pid)) return notUs(`${origin} answered without a numeric "pid"`);
  if (!isStringArray(roots)) return notUs(`${origin} answered without a "roots" array of strings`);
  if (!isStringArray(documents)) return notUs(`${origin} answered without a "documents" array of strings`);
  if (!isTroubleArray(unreachableRoots)) {
    return notUs(`${origin} answered without an "unreachableRoots" array of {root, reason}`);
  }
  if (rootsProblem !== null && typeof rootsProblem !== "string") {
    return notUs(`${origin} answered with a "rootsProblem" that is neither a string nor null`);
  }

  // OPTIONAL PAIR (stable-origin spec § 7): absent reads as "the host did not say" — an older
  // build, which is itself the signal — but PRESENT and mistyped refuses like every other field:
  // strictness is about what was said, and these were said.
  const { build, startedAt } = said;
  if (build !== undefined && typeof build !== "string") return notUs(`${origin} answered with a "build" that is not a string`);
  if (startedAt !== undefined && typeof startedAt !== "string") return notUs(`${origin} answered with a "startedAt" that is not a string`);

  const { version, seat } = said;
  if (version !== undefined && (typeof version !== "string" || version === "")) return notUs(`${origin} answered with an invalid "version"`);
  if (seat !== undefined && seat !== null && (typeof seat !== "string" || seat.trim() === "")) return notUs(`${origin} answered with an invalid "seat"`);

  return {
    ok: true,
    facts: {
      protocol: theirs, epoch, pid, roots, documents, unreachableRoots, rootsProblem,
      ...(syncTrouble === undefined ? {} : { syncTrouble }),
      build: build ?? null, startedAt: startedAt ?? null,
      ...(version === undefined ? {} : { version }),
      ...(seat === undefined ? {} : { seat }),
    },
  };
};

/**
 * The refusal, in words somebody can act on.
 *
 * A REFUSAL WITH NO DOOR IS A WALL. Naming both versions says what happened; naming the remedy is
 * what makes the message worth printing. It never offers to negotiate down: a client speaking an
 * older dialect to a park it cannot resume loses a wake, and a lost wake is silent -- the whole
 * reason this refuses instead of trying.
 *
 * The advice branches on DIRECTION, because the two cases have opposite doors: a server older than
 * this client is a process to stop, and a server newer than it is an install to upgrade. Telling
 * someone to upgrade when they should be stopping something is a door drawn on a wall.
 */
export const mismatchMessage = (h: VersionMismatch, origin: string): string => {
  const which = h.theirs < h.ours ? "older" : "newer";
  const named = h.pid === undefined ? "" : ` (pid ${h.pid})`;
  const remedy = which === "older"
    ? `Stop that server${h.pid === undefined ? "" : ` — \`kill ${h.pid}\``} and the newer install will start one of its own on the next command; or upgrade the older install so both speak the same protocol.`
    : `Upgrade this older \`zettel\` install so it speaks the server's protocol; or stop the newer server${h.pid === undefined ? "" : ` — \`kill ${h.pid}\``} and let this one start its own.`;
  // "the server is the OLDER of the two" is a fixed clause on purpose. Both halves of this message
  // mention both words -- the advice for a newer server begins "upgrade this older install" -- so
  // there is no way to read the direction off the prose without one phrase that only ever says it
  // one way. A test asserting /older/ passed on the newer message before this existed.
  return `the server at ${origin}${named} speaks zettel protocol ${h.theirs}; this install speaks ${h.ours}. ` +
    `Refusing rather than guessing: the server is the ${which} of the two, and a client that talks a protocol ` +
    `it does not know can drop a wake without either side noticing. ${remedy}`;
};
