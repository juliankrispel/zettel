import type { Wake } from "./decide.ts";
import { cliInvocation } from "../paths.ts";

// One answer to "how is this CLI invoked", from paths.ts — which knows whether we are running
// from a tarball (where `zettel` is a real binary) or from source (where it is not). Evaluated
// at module scope: `cliInvocation()` does not touch the tsx loader in bundle mode, so this is
// safe to compute eagerly rather than lazily.
export const CLI = cliInvocation();

// The presence roster IS the dispatch table (spec Part B). A ONE-SHOT read: `watch` stays
// connectionless, because holding an SSE stream open purely to learn who is connected would
// reintroduce the reconnect concern the directory-watch transport exists to delete — trading the
// whole benefit of that decision for one boolean.
//
// Failure is DEFINED, not incidental: no butler configured, unreachable, slow, or malformed all
// mean "empty roster", which routes to "nobody holds this seat". That is the correct answer and it
// matches the state of the world — no butler, therefore no live sessions connected through one.
/**
 * Whether the roster could be READ, kept separate from what it contained. Collapsing these into
 * one empty set destroys exactly the distinction the spec requires `--dry-run` to surface:
 * "nobody holds this seat" and "I could not reach the butler to ask" route the same way but are
 * not the same fact, and an operator debugging a silent doorbell needs to know which one they
 * have. Found by running the e2e, which printed "roster empty or unreachable" against a butler
 * that was demonstrably reachable and genuinely empty.
 */
export interface RosterRead {
  readonly reachable: boolean;
  readonly seats: ReadonlySet<string>;
  readonly failure: RosterFailure | null;
}

/**
 * WHY the roster could not be read, kept separate from the fact that it could not.
 *
 * `reachable: false` alone was enough while a missing butler was unusual. Idle-exit makes
 * "nothing is listening" the ordinary case, and the four ways to fail want different things
 * from the caller: `refused` wants a butler started, `vanished` wants the same thing but is a
 * DIFFERENT wire-level fact (see below), `timeout` wants patience or a look at the server,
 * `unusable` wants a bug report. Folding them together hands an agent one sentence that is
 * wrong for three of the four.
 *
 * `vanished` exists because idle-exit opens a window `refused` cannot honestly cover: a
 * connection already sitting in the kernel's accept queue at the moment the butler exits gets
 * ACCEPTED and then torn down, which arrives as ECONNRESET or (mid-response) undici's
 * UND_ERR_SOCKET -- never ECONNREFUSED, because the OS already accepted it before the process
 * exited. Measured (whole-branch review, 30 trials aimed at the idle-exit deadline ±8ms):
 * ECONNREFUSED 15, ECONNRESET 12, UND_ERR_SOCKET 1, live 2. Widening `refused` to swallow these
 * was rejected: its rendered sentence says "(connection refused)", which is not what happened to
 * a connection the kernel had already accepted, and a wrong wire-level claim undermines the same
 * trust this classification exists to protect. A separate cause keeps the user-facing sentence
 * honest about WHAT was observed while still landing on the same practical advice as `refused`
 * (rosterAbsenceLines names the same `zettel edit <dir>` escape for both, unconditionally) --
 * because the fact that matters to the reader, "nothing is there any more", is identical either
 * way; only the wire-level description differs.
 */
export type RosterFailure = "no-butler" | "refused" | "vanished" | "timeout" | "unusable";

const failed = (failure: RosterFailure): RosterRead => ({ reachable: false, seats: new Set(), failure });

export const fetchRoster = async (butler: string | null, timeoutMs = 1500): Promise<RosterRead> => {
  if (butler === null) return failed("no-butler"); // we never got to ask
  try {
    const res = await fetch(`${butler.replace(/\/$/, "")}/roster`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return failed("unusable");
    const seats = (await res.json()) as unknown;
    if (!Array.isArray(seats)) return failed("unusable");
    return {
      reachable: true,
      failure: null,
      seats: new Set(
        seats
          .map((s) => (s as { agent?: unknown } | null)?.agent)
          .filter((a): a is string => typeof a === "string"),
      ),
    };
  } catch (err) {
    // MEASURED on Node v22.22.2, not assumed: a refused connection arrives as
    // TypeError("fetch failed") whose `cause.code` is ECONNREFUSED -- for a 127.0.0.1 host
    // (cause: Error) and for a dual-stack `localhost` (cause: AggregateError) alike. A timeout
    // from AbortSignal.timeout arrives as a TimeoutError with no cause.
    if ((err as Error)?.name === "TimeoutError") return failed("timeout");
    const code = (err as { cause?: { code?: unknown } })?.cause?.code;
    if (code === "ECONNREFUSED") return failed("refused");
    // A connection the kernel had already accepted, torn down before or during the response:
    // ECONNRESET when the socket is destroyed right after accept, UND_ERR_SOCKET (undici's "other
    // side closed") when it is destroyed mid-response after headers went out. Both are the same
    // user-facing fact as `refused` -- see the RosterFailure doc comment above -- but a DIFFERENT
    // wire-level fact, so they get their own cause rather than being folded into "connection
    // refused", which they were not.
    if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return failed("vanished");
    return failed("unusable");
  }
};

export type Route =
  | { readonly kind: "await"; readonly seat: string; readonly line: string }
  | { readonly kind: "unheld"; readonly line: string };

// Dispatch rule: roster-present → leave it for the holder; roster-absent → say so and stop.
//
// The second branch used to spawn. It does not any more (2026-07-28 descope — see watch/index.ts
// and `docs/agent-presence.md` § 8), so the kind is `unheld`: it names the state observed rather
// than an action taken, and there is now no action to name. Renamed rather than left as "spawn" on
// purpose — a route called `spawn` that spawns nothing is precisely the kind of stale vocabulary a
// later reader implements back into existence.
//
// The present branch still dissolves two-writers-on-one-seat STRUCTURALLY rather than by
// discipline. It is the same move as row 14's identity work: make the bad state unrepresentable
// instead of guarding against it.
//
// The wording of `line` is a gate, not a detail (spec gate 13). `watch` knows the seat is HELD;
// it cannot observe whether the holder ever looks. Saying "delivered" would assert a fact not in
// evidence, and would be strictly worse than the 668 s incident — there, at least nothing claimed
// the mention had been picked up. The residual risk is real and named in the spec: v0's present
// branch is only as good as the holder's manners (CLAUDE.md carries the covenant), which is
// exactly why the v1 `event: mention` frame exists.
//
// The unheld branch's wording is a gate for the mirror-image reason: it must say what a human has
// to DO. "answer in a session" is the whole instruction, and the file list is what they need.
//
// THE PARENTHETICAL IS LOAD-BEARING. Three states route here and they are not the same fact: the
// butler said nobody is connected, or the butler could not be asked at all, or other seats are
// connected but not this one. Row 4's end-to-end run caught exactly this conflation — the code
// printed "roster empty or unreachable" against a butler that was demonstrably reachable and
// genuinely empty — and the first draft of the descope dropped the distinction again by leaving no
// slot for it. It costs nothing to carry and it is the only thing an operator has to work with at
// 2am when the doorbell seems mute: "nobody is there" and "I could not find out" want opposite
// next moves. It lives in the LINE, not just in `RosterRead`, because the line is where someone
// debugging this will actually look.
const whyUnheld = (roster: RosterRead): string =>
  !roster.reachable
    ? "roster unreachable — could not ask"
    : roster.seats.size === 0
      ? "roster reachable and empty"
      : "other seats connected, not this one";

export const routeWake = (self: string, roster: RosterRead, wakes: readonly Wake[]): Route => {
  const files = wakes.map((w) => `${w.file} from ${w.from}`).join(", ");
  if (roster.seats.has(self)) {
    return { kind: "await", seat: self, line: `awaiting ${self} (holder owns the poll) [${files}]` };
  }
  return {
    kind: "unheld",
    line: `no holder for ${self} - answer in a session (${whyUnheld(roster)}) [${files}]`,
  };
};
