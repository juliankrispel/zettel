import type { Wake } from "./decide.ts";

// The presence roster IS the dispatch table (spec Part B). A ONE-SHOT read: `watch` stays
// connectionless, because holding an SSE stream open purely to learn who is connected would
// reintroduce the reconnect concern the directory-watch transport exists to delete — trading the
// whole benefit of that decision for one boolean.
//
// Failure is DEFINED, not incidental: no butler configured, unreachable, slow, or malformed all
// mean "empty roster", which routes to always-spawn. That is the correct unattended behaviour and
// it matches the state of the world — no butler, therefore no live sessions connected through one.
export const fetchRoster = async (butler: string | null, timeoutMs = 1500): Promise<ReadonlySet<string>> => {
  if (butler === null) return new Set();
  try {
    const res = await fetch(`${butler.replace(/\/$/, "")}/roster`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return new Set();
    const seats = (await res.json()) as unknown;
    if (!Array.isArray(seats)) return new Set();
    return new Set(
      seats
        .map((s) => (s as { agent?: unknown } | null)?.agent)
        .filter((a): a is string => typeof a === "string"),
    );
  } catch {
    return new Set();
  }
};

export type Route =
  | { readonly kind: "await"; readonly seat: string; readonly line: string }
  | { readonly kind: "spawn"; readonly line: string };

// Dispatch rule: roster-present → leave it for the holder; roster-absent → spawn.
//
// This dissolves two-writers-on-one-seat STRUCTURALLY rather than by discipline — `watch` never
// starts a second session on an occupied seat, so the state cannot be reached by this path at
// all. It is the same move as row 14's identity work: make the bad state unrepresentable instead
// of guarding against it.
//
// The wording of `line` is a gate, not a detail (spec gate 13). `watch` knows the seat is HELD;
// it cannot observe whether the holder ever looks. Saying "delivered" would assert a fact not in
// evidence, and would be strictly worse than the 668 s incident — there, at least nothing claimed
// the mention had been picked up. The residual risk is real and named in the spec: v0's present
// branch is only as good as the holder's manners (CLAUDE.md carries the covenant), which is
// exactly why the v1 `event: mention` frame exists.
//
// The two spawn reasons stay distinguishable on purpose: an operator reading `--dry-run` output
// must be able to tell "nobody holds this seat" from "I could not reach the butler to ask".
export const routeWake = (self: string, roster: ReadonlySet<string>, wakes: readonly Wake[]): Route => {
  const files = wakes.map((w) => w.file).join(", ");
  if (roster.has(self)) {
    return { kind: "await", seat: self, line: `awaiting ${self} (holder owns the poll)` };
  }
  const why = roster.size === 0 ? "roster empty or unreachable" : `${self} not in roster`;
  return { kind: "spawn", line: `spawn for ${self} — ${why} [${files}]` };
};

// What the spawned session is told: WHERE the record is, EVERY file that woke us, and who sent
// each. Nothing else — no thread text, no projection.
//
// There is no txn → thread-handle mapping in the codebase, and building one would require loading
// the document, the exact coupling this design deletes. So the session runs `zettel read` itself,
// exactly as an operator session would. The plural matters: one dispatch may answer several
// summonses (queue.ts), and the session must know every door it was called to.
export const buildPointer = (dir: string, self: string, wakes: readonly Wake[]): string => {
  const summons = wakes.map((w) => `  - ${w.file} (from ${w.from})`).join("\n");
  return [
    `You are ${self}, answering a mention in the Zettel record at ${dir}.`,
    ``,
    `You were summoned by ${wakes.length === 1 ? "this transaction" : `these ${wakes.length} transactions`}:`,
    summons,
    ``,
    `Read CLAUDE.md first. Then find the thread(s) with:`,
    `  zettel read ${dir} --comments`,
    `and answer in your own voice with:`,
    `  zettel reply ${dir} <thread-handle> <markdown>`,
    ``,
    `Reply to every thread you were summoned to, then stop. Do not resolve threads you did not`,
    `open. If a mention does not actually ask you anything, a brief acknowledgement is fine.`,
  ].join("\n");
};
