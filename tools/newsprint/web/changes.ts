// tools/newsprint/web/changes.ts
//
// A transaction, read as a human act.
//
// The record says what happened; this module says it in the words a reader has. It composes
// machinery that already exists rather than growing a second summarizer: `classifyTxnActivity`
// answers WHAT, the envelope answers WHO and WHY, and (Task 2) `footprintOf` + `Store.docAt`
// answer WHERE and show the ink. Nothing here builds DOM and nothing here writes.
//
// TWO PINS, both inherited from `attention.ts` and both worth restating because the comfortable
// choice is the wrong one:
//
// (1) ORDER IS ARRIVAL, NEVER CLAIMED TIME. `meta.time` is a claim a writer made about its own
//     clock. Sorting by it buries a late-merged offline transaction at the bottom of the ledger
//     precisely when it is the thing you most needed to notice. The claim survives as a LABEL.
//     The input is the arrival log's own order; the output is that order reversed, and this is
//     the ONE place that reversal lives.
// (2) A MALFORMED TRANSACTION COSTS ITS ROW, NOT THE LEDGER. Envelopes off the wire are
//     untrusted input. A shape this code cannot read is skipped, never thrown -- the loader's
//     quarantine remains the authority on whether a transaction integrates at all.
import type { OrderedKey } from "@zettel/marginalia";
import type { Doc, Transaction } from "@zettel/model";
import { rangeStart, txnFromJson } from "../../collab-proto/src/txn-io.ts";
import { classifyTxnActivity, type ActivityKind } from "./activity.ts";
import { agentShaped } from "./attribution.ts";

/** A transaction file as the client holds it: the butler's filename plus its bytes. */
export interface TxnFileRef {
  readonly name: string;
  readonly json: string;
}

/**
 * The three Store reads this module needs, and only those.
 *
 * Deliberately a structural interface rather than a `Client`: the pane needs the scrub reads,
 * not the whole client, so `applyExternal` and the write path stay unreachable from here by
 * construction. `Client` satisfies this shape as-is.
 */
export interface ChangesSource {
  readonly logKeys: () => readonly OrderedKey[];
  readonly docAt: (count: number) => Doc;
  readonly logTxnAt: (index: number) => Transaction | null;
}

export interface ChangeAct {
  /** The transaction filename. Stable, unique per write, and the read-ledger's identity. */
  readonly file: string;
  readonly seat: string;
  /** Agents render italic, humans small-caps -- the same distinction the masthead draws. */
  readonly agentShaped: boolean;
  readonly kind: ActivityKind;
  /** The writer's `-m` claim, when they made one. Never fact, never a stand-in string. */
  readonly message?: string;
  /** The writer's claimed wall-clock. A label. See pin (1). */
  readonly claimedTime?: number;
  readonly thread?: string;
  /** Canonical log position, or null when this file is not in the log the source reports. */
  readonly logIndex: number | null;
}

// Keyed the way `attention-persistence.ts` keys its scope: a JSON array, so no separator
// character can ever collide with an agent name.
const logIndexKey = (seq: number, agent: string, counter: number): string =>
  JSON.stringify([seq, agent, counter]);

/**
 * Acts for every readable file, NEWEST ARRIVAL FIRST.
 *
 * `arrivalOrder` is oldest-first, exactly as `createArrivalLog().events()` reports it.
 */
export const buildChangeActs = (
  arrivalOrder: readonly TxnFileRef[],
  source: ChangesSource,
): readonly ChangeAct[] => {
  const indexByKey = new Map<string, number>();
  source.logKeys().forEach((key, index) => {
    indexByKey.set(logIndexKey(key.seq, key.agent, key.counter), index);
  });

  const acts: ChangeAct[] = [];
  for (const ref of arrivalOrder) {
    let env;
    try {
      env = txnFromJson(ref.json);
    } catch {
      continue; // pin (2)
    }
    const activity = classifyTxnActivity(env.ops);
    const at = indexByKey.get(logIndexKey(env.seq, env.agent, rangeStart(env.range)));
    acts.push({
      file: ref.name,
      seat: env.agent,
      agentShaped: agentShaped(env.agent),
      kind: activity.kind,
      ...(env.meta.message === undefined ? {} : { message: env.meta.message }),
      ...(env.meta.time === undefined ? {} : { claimedTime: env.meta.time }),
      ...(activity.thread === undefined ? {} : { thread: activity.thread }),
      logIndex: at ?? null,
    });
  }
  return acts.reverse(); // pin (1): the pane reads newest first
};
