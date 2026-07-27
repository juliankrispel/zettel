import { mentionedSeats } from "@zettel/marginalia";

/** A txn that summons this seat: which file it was, and who wrote it. */
export interface Wake {
  readonly file: string;
  readonly from: string;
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
  return { file, from: agent };
};
