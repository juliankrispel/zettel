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
import { footprintOf, type OrderedKey } from "@zettel/marginalia";
import { readingOf, type Doc, type PositionId, type Reading, type Transaction } from "@zettel/model";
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
 * Deliberately a structural interface rather than a `Client`: the pane needs these three Store
 * history reads, not the whole client, so `applyExternal` and the write path stay unreachable
 * from here by construction. `Client` satisfies this shape as-is.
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
  /** The blocks this act touched. Empty when the act has no canonical log position. */
  readonly blocks: readonly ActBlock[];
}

export interface ActBlock {
  /**
   * The `agent:counter` block-marker key. The SAME shape `footprintOf` mints and
   * `view-dom`'s `zid` stamps as `data-z` -- see footprint.ts's header on why nothing
   * structural ties those two one-liners together, and why a consumer has to assert the
   * coupling rather than assume it.
   */
  readonly key: string;
  /** `serializePositionId` -- the rendered block's DOM id, for scoping and scrolling. */
  readonly handle: string;
  /** The heading standing above this block, in words. Absent when none does. */
  readonly heading?: string;
}

/** One block's text on either side of one act. Built on demand -- see `actInk`. */
export interface ActInk {
  readonly key: string;
  readonly before: string;
  readonly after: string;
}

// Mark-resolved block types that name a section. Compared against `BlockSpan.effectiveType`, so a
// paragraph a `blockType` mark turned into a heading counts as one.
const HEADING_TYPES: ReadonlySet<string> = new Set(["heading", "heading-2", "heading-3"]);

/**
 * `footprintOf` mints `agent:counter`; `Reading` takes a `PositionId`. `parsePositionId` is NOT the
 * converter -- it parses the dense wire format (`${counter}.${base64url(agent)}`), a different
 * encoding. `lastIndexOf` rather than `split`, because a seat name may contain a slash but the
 * counter is always the final segment.
 */
const parseKey = (key: string): PositionId => {
  const at = key.lastIndexOf(":");
  return { agent: key.slice(0, at), counter: Number(key.slice(at + 1)) };
};

/**
 * The heading standing at or above a block, resolved through `Reading` ALONE.
 *
 * BOUNDED BY CONSTRUCTION, and that is the requirement rather than a nicety.
 * `scripts/whole-record-fence.test.ts` forbids an unbounded whole-record read on this
 * keypress-reachable layer, so enumerating every block to build a heading index -- what this
 * function did in its first form, with `doc.store.runs()` -- is not available here. Nor is
 * `attribution.ts`'s neighbouring `store.runs()`, however much it looks like a licence: that
 * allowlist row is rowClass "migrate", which is grandfathered debt awaiting migration, not a
 * pattern to copy. The fence's own message says what is owed instead: "a read on this layer must
 * become BOUNDED -- use a Reading method".
 *
 * `blockAt` answers with the nearest STRICTLY PRECEDING marker. That asymmetry is normally the
 * composition hazard `reading.ts`'s own header warns about -- and it is exactly the right
 * primitive for ONE step backwards, which is all this walk ever takes at a time.
 *
 * THE MEMO IS WHAT MAKES THIS CHEAP RATHER THAN QUADRATIC, and it is the whole reason a backward
 * walk is affordable at all. Each walk stops at the first block whose answer is already known, and
 * every block it passed on the way is recorded with the answer, so across ONE build each block is
 * visited at most once no matter how many acts touched it. Remove the memo and this becomes
 * O(blocks above) per block per act -- quadratic across a long ledger, which is the trap the old
 * forward pass existed to avoid and which this cache closes without the whole-record read. Gated
 * by "resolving many blocks under one heading is bounded" in changes.test.ts.
 *
 * A block with no heading above it answers `undefined` rather than a stand-in string. The caller
 * renders that absence; it does not borrow the next heading down. `undefined` is MEMOIZED as an
 * answer in its own right -- a `Map` that has the key holds a real result, so the lede paragraphs
 * above the first heading are not re-walked once each.
 *
 * EXPORTED FOR ITS GATE, and for nothing else -- `buildChangeActs` is the only caller. The claim
 * this function makes is about CALL COUNTS, and a call count can only be measured by handing the
 * thing a counting `Reading`; a bound asserted in prose is a comment, not a contract.
 */
export const headingResolver = (reading: Reading): ((markerId: PositionId) => string | undefined) => {
  const memo = new Map<string, string | undefined>();
  return (markerId) => {
    // The blocks passed on the way down, all of which inherit whatever this walk finds.
    const chain: string[] = [];
    let at: PositionId | null = markerId;
    let answer: string | undefined;
    while (at !== null) {
      const key = `${at.agent}:${at.counter}`;
      if (memo.has(key)) { answer = memo.get(key); break; }
      const span = reading.blockSpan(at);
      if (span === null) break; // no block here -- nothing to inherit, and nothing above to ask
      if (HEADING_TYPES.has(span.effectiveType)) { answer = span.text; memo.set(key, answer); break; }
      chain.push(key);
      // `contentStart` IS the marker's own offset + 1, so this is the marker's own offset -- and
      // `blockAt` is strictly preceding, which makes it the block one step above. Asking about
      // `contentStart` itself would answer with THIS block and loop forever.
      at = reading.blockAt(span.contentStart - 1);
    }
    for (const key of chain) memo.set(key, answer);
    return answer;
  };
};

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
  const keys = source.logKeys();
  const indexByKey = new Map<string, number>();
  keys.forEach((key, index) => {
    indexByKey.set(logIndexKey(key.seq, key.agent, key.counter), index);
  });

  // ONE document for the whole build, and one projection of it.
  //
  // A historical act's ids still resolve here: `offsetOf` gives a tombstoned id a live COLLAPSE
  // POINT -- which is exactly where a deletion's footprint belongs -- and `null` for an id this
  // version never saw, which `footprintOf` already skips. Resolving each act against its own
  // `docAt` instead would cost a full replay per act, and the lane's lit set is recomputed on
  // every scheduled attribution paint. See this task's header for the whole argument.
  //
  // Built lazily so a record with no readable transactions never replays anything at all. The
  // `Reading` here is the SAME memo entry `footprintOf` uses for this doc -- `readingOf` keys its
  // WeakMap on `doc.store`, so asking for it costs nothing beyond what the footprint already paid.
  let headCache: {
    readonly doc: Doc;
    readonly reading: Reading;
    readonly headingFor: (markerId: PositionId) => string | undefined;
  } | undefined;
  const head = () => (headCache ??= (() => {
    const d = source.docAt(keys.length);
    const reading = readingOf(d);
    // ONE resolver for the whole build, because its memo is what bounds the backward walks.
    // Minting one per act would throw the shared answers away between acts and put the quadratic
    // cost straight back -- see `headingResolver`'s own header.
    return { doc: d, reading, headingFor: headingResolver(reading) };
  })());

  const blocksOf = (logIndex: number): readonly ActBlock[] => {
    const txn = source.logTxnAt(logIndex);
    if (txn === null) return [];
    const { doc: headDoc, reading, headingFor } = head();
    return footprintOf(headDoc, [txn]).flatMap((key): ActBlock[] => {
      const id = parseKey(key);
      // Non-null by construction: every key `footprintOf` returns names a LIVE block marker.
      // Refusing rather than substituting if that ever stops holding -- a row naming nothing is
      // worse than one row fewer.
      const span = reading.blockSpan(id);
      if (span === null) return [];
      const heading = headingFor(id);
      return [{
        key,
        handle: span.key, // BlockSpan.key IS serializePositionId(markerId)
        ...(heading === undefined ? {} : { heading }),
      }];
    });
  };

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
      blocks: at === undefined ? [] : blocksOf(at),
    });
  }
  return acts.reverse(); // pin (1): the pane reads newest first
};

/**
 * One act's ink: the text of each block it touched, immediately before and immediately after it.
 *
 * ON DEMAND, ONE ACT AT A TIME. This is the expensive read -- two `docAt` replays -- and it is
 * called only when a reader selects an act, which is the only moment a before/after is shown.
 * Never call it in a loop over the ledger, and never from a paint.
 *
 * A block absent from one side reads as "" rather than as missing: it did not exist yet, or no
 * longer does, and both are ordinary. Absence refuses to substitute a stand-in sentence; it
 * substitutes nothing, and the view says which side is empty.
 */
export const actInk = (act: ChangeAct, source: ChangesSource): readonly ActInk[] => {
  if (act.logIndex === null) return [];
  const txn = source.logTxnAt(act.logIndex);
  if (txn === null) return [];
  // Two FRESH docs, so these are two memo misses by construction -- each pays one `Reading`
  // recompute. That is the same per-position cost the retired scrubber paid on every tick, and
  // it is charged here to one act, on one click.
  const after = readingOf(source.docAt(act.logIndex + 1));
  const before = readingOf(source.docAt(act.logIndex));
  return act.blocks.map((block) => {
    const id = parseKey(block.key);
    // `blockSpan` returns null for a marker this version never saw AND for a deleted one. Both
    // mean "no block on this side", which is exactly what "" says.
    return {
      key: block.key,
      before: before.blockSpan(id)?.text ?? "",
      after: after.blockSpan(id)?.text ?? "",
    };
  });
};

/**
 * The acts that touched one block, in the order given.
 *
 * A FILTER, not a mode: nothing here is remembered, and the caller holds the scope in ordinary
 * state it can drop. That is the whole difference between "click a block to see its acts" and
 * a mode selector, which would owe the reader an answer about whether it sticks.
 */
export const actsForBlock = (acts: readonly ChangeAct[], handle: string): readonly ChangeAct[] =>
  acts.filter((act) => act.blocks.some((block) => block.handle === handle));

/**
 * What the two surfaces that read this ledger each need, derived ONCE from ONE read set.
 *
 * The lane's amber and the pane's unread rows are the same fact wearing two clothes. Deriving
 * them separately is how two watermarks are born, and a second watermark does not merely
 * duplicate the first -- it drifts from it, and then each lies about the other. So this is the
 * only place either is computed, and `readFiles` (attention-persistence.ts's reader-local set,
 * the one the bell already keeps) is the only input it is computed from.
 */
export interface ChangesView {
  /** The acts to paint, scoped if the reader scoped them. Newest first. */
  readonly acts: readonly ChangeAct[];
  /**
   * Block keys changed since this reader last read -- the lane's lit set.
   *
   * PANE-SCOPED BY DEFAULT. A heavily worked record would otherwise open as a column of amber,
   * which is noise rather than information.
   */
  readonly lit: ReadonlySet<string>;
  /**
   * Whether anything in the WHOLE record is unseen -- the masthead dot.
   *
   * Deliberately blind to the scope: a dot that goes dark because the reader happened to scope
   * to a quiet block is a dot that lies about the document.
   */
  readonly unseen: boolean;
}

/**
 * READ-ONLY, and structurally so: it takes a read SET and returns a view. There is no ledger
 * writer in this signature, which is why rendering an act can never acknowledge it.
 */
export const changesView = (
  acts: readonly ChangeAct[],
  readFiles: ReadonlySet<string>,
  scope: string | null,
): ChangesView => {
  const scoped = scope === null ? acts : actsForBlock(acts, scope);
  const lit = new Set<string>();
  for (const act of scoped) {
    if (readFiles.has(act.file)) continue;
    for (const block of act.blocks) lit.add(block.key);
  }
  return { acts: scoped, lit, unseen: acts.some((act) => !readFiles.has(act.file)) };
};

/** One arrival, as the ledger needs to see it: a filename, in the order this tab saw it. */
export interface ArrivalRef {
  readonly file: string;
}

/**
 * The ledger, memoized -- because reading it sits in a seam that MUST NOT BE O(history).
 *
 * `changesActs()` is read by the lane's `lit` accessor, which runs on every scheduled attribution
 * paint, and a build projects the head document (`docAt` + `readingOf` + a `footprintOf` per act).
 * So the whole point of this function is the fast path: two integer comparisons, no allocation,
 * no projection. It is the same shape `createAttributionIndexCache` uses next door.
 *
 * WHY THE KEY IS NOT SIMPLY "how many files does the client hold".
 *
 * The client's file array grows on every LOCAL COMMIT -- that is, while the reader is typing.
 * Keying on it would rebuild the entire ledger on a seam whose whole invariant is that it does
 * not walk the record. But keying on arrivals ALONE has the opposite hole: an arrival whose file
 * the client does not yet hold is skipped (it cannot be read), and nothing would ever bring it
 * back, because its landing changes the file count and not the arrival count.
 *
 * So the file count is consulted only when the last build actually skipped something. A build
 * that read every arrival is complete, and a local commit cannot make it less so.
 */
export const createChangesLedger = (): ((
  arrivals: readonly ArrivalRef[],
  files: readonly TxnFileRef[],
  source: ChangesSource,
) => readonly ChangeAct[]) => {
  let cache: {
    readonly arrivals: number;
    readonly files: number;
    readonly skipped: boolean;
    readonly acts: readonly ChangeAct[];
  } | null = null;

  return (arrivals, files, source) => {
    if (
      cache !== null
      && cache.arrivals === arrivals.length
      && (!cache.skipped || cache.files === files.length)
    ) return cache.acts;

    // Index the record's files ONCE. `Client.files()` is an array, so a `.find` per arrival would
    // be O(record²) on a surface whose whole point is a long history.
    const byName = new Map(files.map((f) => [f.name, f.json]));
    let skipped = false;
    const refs = arrivals.flatMap((arrival): TxnFileRef[] => {
      const json = byName.get(arrival.file);
      // An arrival whose file the client does not hold is not an act anyone can read. Skipping
      // it is the refusal; there is no substitute envelope. It is also transient, which is
      // exactly what `skipped` records -- see this function's own header.
      if (json === undefined) { skipped = true; return []; }
      return [{ name: arrival.file, json }];
    });
    const acts = buildChangeActs(refs, source);
    cache = { arrivals: arrivals.length, files: files.length, skipped, acts };
    return acts;
  };
};
