import { mentionedSeats } from "@zettel/marginalia";

/** A txn that summons this seat: which file it was, who wrote it, and where it sits in the log. */
export interface Wake {
  readonly file: string;
  readonly from: string;
  /**
   * The envelope's Lamport `seq`, so a reader can resume from a cursor instead of from a guess.
   *
   * This is the whole reason the resident stream is worth emitting as JSON: paired with
   * `read <dir> --since <seq>` it turns "what did I miss" into a bounded question with an exact
   * answer, which is the property `/events?since=<seq>` was already built and gated for (see
   * docs/agent-presence.md and the watch design's gates 14 and 16 — "no silent gap"). Without
   * it, a reader that drops out has nothing to resume from and starts inventing cursors of its
   * own; one such invention lost a mention on 2026-08-13.
   *
   * `null` when the envelope carries no usable seq. Absence, never a stand-in number: a
   * fabricated cursor would resume from the wrong place silently, which is worse than refusing.
   */
  readonly seq: number | null;
}

// Is this txn file a summons for `self`? Decided from the ENVELOPE ALONE — no document is
// loaded, which is the whole architectural point (spec, § "Decide, cheaply"): a watcher that
// holds no document gets convergence for free and cannot drift from the record. It is also what
// keeps the wake decision cheap enough to run per file rather than per model call.
//
// Two skips, for different reasons:
//
//   - `agent === self` — a reply this seat wrote is itself a new file, so answering it would
//     loop forever. This is the only rule standing between the doorbell and a runaway, which is
//     why watch-decide.test.ts mutation-checks it rather than merely covering it.
//
//   - anything unparseable — one hostile or half-written file must never stop the doorbell
//     answering the next one (the loader-quarantine posture of row 2). `fs.watch` fires on files
//     that are still being written, so a parse failure here is EXPECTED traffic, not an error
//     condition; the reconcile sweep re-offers the completed file moments later.
export const decideWake = (file: string, json: string, self: string): Wake | null => {
  let env: unknown;
  try {
    env = JSON.parse(json);
  } catch {
    return null;
  }
  const agent = (env as { agent?: unknown } | null)?.agent;
  if (typeof agent !== "string") return null;
  if (agent === self) return null;
  // `mentionedSeats` is defensive by contract — unique, and `[]` for anything it cannot read —
  // so a malformed `ops` needs no separate guard here: it simply mentions nobody.
  if (!mentionedSeats(env).includes(self)) return null;
  const rawSeq = (env as { seq?: unknown } | null)?.seq;
  const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : null;
  return { file, from: agent, seq };
};
