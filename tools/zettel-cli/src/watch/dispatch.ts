import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Wake } from "./decide.ts";

// How this CLI is actually invoked. There is NO `zettel` binary — the package declares a `bin`
// but it is a private workspace package and nothing links it, so `zettel read …` is a command
// that does not exist on this machine. The first draft of the pointer told the spawned session
// to run exactly that, and the first draft of the allowlist permitted exactly that: the session
// would have been briefed to run an unavailable command, and allowed to run only the command it
// could not run. Both were caught by Task 7 step 6, before a single real spawn.
//
// Resolved from this module's own location so it survives being run from any cwd.
export const CLI = `node --import tsx ${join(dirname(dirname(fileURLToPath(import.meta.url))), "index.ts")}`;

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
}

const unreachable: RosterRead = { reachable: false, seats: new Set() };

export const fetchRoster = async (butler: string | null, timeoutMs = 1500): Promise<RosterRead> => {
  if (butler === null) return unreachable; // no butler configured: we never got to ask
  try {
    const res = await fetch(`${butler.replace(/\/$/, "")}/roster`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return unreachable;
    const seats = (await res.json()) as unknown;
    if (!Array.isArray(seats)) return unreachable;
    return {
      reachable: true,
      seats: new Set(
        seats
          .map((s) => (s as { agent?: unknown } | null)?.agent)
          .filter((a): a is string => typeof a === "string"),
      ),
    };
  } catch {
    return unreachable;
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
// to DO. "summon by hand" is the whole instruction, and the file list is what they need to do it.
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
  const files = wakes.map((w) => w.file).join(", ");
  if (roster.seats.has(self)) {
    return { kind: "await", seat: self, line: `awaiting ${self} (holder owns the poll)` };
  }
  return {
    kind: "unheld",
    line: `no holder for ${self} — summon by hand (${whyUnheld(roster)}) [${files}]`,
  };
};

// KEPT THROUGH THE 2026-07-28 DESCOPE, deliberately, and currently called by nothing in this verb.
// The briefing survives its spawner: board row 15 (the summon affordance) copies a paste-able
// `claude -p` command out of the document, and the whole point of that row is ONE source of truth
// for the briefing — the terminal summons and any future automated one must say the same words.
// This moves to `@zettel/marginalia` in that slice, not this one, so it stays here and stays
// gated. Delete it only if row 15 dies too.
//
// What the briefed session is told: WHERE the record is, EVERY file that woke us, and who sent
// each. Nothing else — no thread text, no projection.
//
// There is no txn → thread-handle mapping in the codebase, and building one would require loading
// the document, the exact coupling this design deletes. So the session runs `zettel read` itself,
// exactly as an operator session would. The plural matters: one dispatch may answer several
// summonses (queue.ts), and the session must know every door it was called to.
export const buildPointer = (dir: string, self: string, wakes: readonly Wake[], cli = CLI): string => {
  const summons = wakes.map((w) => `  - ${w.file} (from ${w.from})`).join("\n");
  return [
    `You are ${self}, answering a mention in the Zettel record at ${dir}.`,
    ``,
    `You were summoned by ${wakes.length === 1 ? "this transaction" : `these ${wakes.length} transactions`}:`,
    summons,
    ``,
    `Read CLAUDE.md first. Then find the thread(s) with:`,
    `  ${cli} read ${dir} --comments`,
    `and answer in your own voice with:`,
    `  ${cli} reply ${dir} <thread-handle> <markdown>`,
    ``,
    `Reply to every thread you were summoned to, then stop. Do not resolve threads you did not`,
    `open. If a mention does not actually ask you anything, a brief acknowledgement is fine.`,
  ].join("\n");
};
