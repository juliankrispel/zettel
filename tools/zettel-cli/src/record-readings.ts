import { classifyRecord, orderKeyOf, parseAnyTxn, txnIdentity, type RecordClass, type SealedAbsence, type TxnFile } from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import type { Doc } from "@zettel/model";
import { readDir } from "./doc-io.ts";
import { landedStateOf } from "./landed-state.ts";
import { openRecord } from "./open-record.ts";
import { applyOnto } from "./read-record.ts";
import { highKeyOf } from "./snapshot.ts";
import type { Warn } from "./epoch-keys.ts";

/**
 * One record's held reading: the document a full fold produces, plus what it was folded from.
 *
 * `sealedAbsent`: which files are sealed to a caller who cannot open them (mcp-tools.ts's
 * `zettel_read` reads this off `openRecord`'s own return today; a `Reading` that dropped it would
 * silently stop reporting which files are "sealed to others" on the regime every real signed
 * record uses). `openRecord` already computes it on every open, so holding it here is free.
 *
 * CAVEAT (2026-09-26 fix round 1): `sealedAbsent` is READER-DEPENDENT — it names files sealed to
 * whichever keys THIS keystore holds, not a property of the record's bytes alone — while `of`'s
 * documented invalidant, below, is `landedStateOf`'s count alone. A keystore that gains a key for
 * an already-absorbed epoch, at a CONSTANT landed count, would serve a stale `sealedAbsent` from
 * the held `Reading` until the next append moves the count. This is a caveat, not a known defect:
 * in practice a usable key arrives as a wrap TRANSACTION, which is itself a landed file and so
 * moves the count and forces a rebuild. But Task 4 is what widened this cache's invalidant to
 * cover `sealedAbsent`, and that widening was not written down anywhere until now.
 */
export interface Reading {
  readonly landed: number;
  readonly txns: readonly TxnFile[];
  readonly baseJson: string;
  readonly cls: RecordClass;
  readonly doc: Doc;
  readonly sealedAbsent: readonly SealedAbsence[];
}

export interface ReadingStats {
  readonly held: number;
  readonly txns: number;
  readonly rebuilds: number;
  readonly tails: number;
  readonly hits: number;
}

export interface RecordReadings {
  readonly of: (dir: string) => Reading;
  readonly forget: (dir: string) => void;
  readonly stats: () => ReadingStats;
}

/** ~24MB at the measured 121 bytes/txn; ~25x this machine's whole 38-record corpus. */
const DEFAULT_BUDGET = 200_000;

/**
 * The new files, when this change is a pure append this reading may absorb. `null` means rebuild.
 *
 * STRICT BY DESIGN: every "not sure" answers `null`, because the cost of a wrong rebuild is one
 * fold and the cost of a wrong append is a document no replica agrees with. That includes every
 * way this function could fail to form an opinion — a file whose envelope will not parse answers
 * `null` too, rather than throwing a read that would otherwise have succeeded.
 *
 * The three questions, in the order they are cheapest to answer:
 *
 *  1. **Did the count go UP, and is every held identity still on disk?** A shrinking or swapped
 *     set is not an append. Identity is `{agent, range}` (`txnIdentity`), never a filename.
 *     The length test is a SHORT-CIRCUIT, not a second guard: removing it reddens nothing,
 *     because the membership test beside it already refuses every shrink (measured 2026-09-26 —
 *     a record that went from 12 files to 11 is caught there, not by the length). It is kept
 *     because it answers the common case without building a set, and because a guard whose
 *     intent is only implied in an inequality of two counts is a guard the next reader deletes.
 *  2. **Does every new transaction sort STRICTLY ABOVE the held reading's high key?** This is the
 *     cascade guard, and it is the one that matters. A transaction genuinely can land with a lower
 *     causal key than one already present — `signed-fixtures.ts` does it deliberately at birth —
 *     and applying it forward onto a document that already absorbed later work orders the two
 *     wrongly. Same rule, same reason, as `lateArrival`'s in `snapshot.ts`.
 *  3. **Does any new transaction carry a `grant` or a `revoke`?** Not because of the tail — `grow`
 *     re-folds, so the tail is classified — but because of the DOCUMENT ALREADY HELD. A grant can
 *     rebind a seat to a canonically-earlier key, and a rebinding "can invalidate grants the
 *     losing key had itself issued — a cascade" (`identity.ts`, case 1). The cascade reaches
 *     BACKWARDS: transactions already folded into `hit.doc` can become chain-invalid, and a
 *     forward-only apply has no way to un-apply them. A revoke does the same with a frontier.
 *     Only a replay from the base can withdraw work, so these rebuild.
 *
 * WHAT THIS NO LONGER HAS TO CHECK (2026-09-26 fix round 1). An earlier version of this function
 * carried the classification instead of recomputing it, and that left a verification bypass:
 * `loadOnto` builds its exclusion set from the fold's `quarantined` names (`doc-dir.ts:482-486`)
 * and treats every other file as eligible, so a file that did not exist when that fold ran was
 * applied with neither its signature nor its key's authorization ever checked — where a full
 * replay would have withheld it. `grow` now folds the fresh log before applying the tail, so the
 * quarantine list always covers the files being applied and correctness is exact by construction.
 * The alternative — verifying the tail here — was rejected deliberately: it means re-implementing
 * signature checking, key authorization, revocation frontiers, the filename/envelope rule and the
 * tv dialect rule beside the fold that already does all five.
 */
const appendOnly = (held: Reading, txns: readonly TxnFile[]): readonly TxnFile[] | null => {
  if (txns.length <= held.txns.length) return null;
  try {
    const known = new Set(held.txns.map((t) => txnIdentity(t.json)));
    if (held.txns.length !== txns.filter((t) => known.has(txnIdentity(t.json))).length) return null;
    const hi = highKeyOf(held.txns);
    if (hi === null) return null;
    const fresh = txns.filter((t) => !known.has(txnIdentity(t.json)));
    for (const t of fresh) {
      const env = parseAnyTxn(t.json);
      const bearing = env as { readonly grant?: unknown; readonly revoke?: unknown };
      if (bearing.grant !== undefined || bearing.revoke !== undefined) return null;
      if (compareOrder(orderKeyOf(env), hi) <= 0) return null;
    }
    return fresh;
  } catch {
    return null; // an unreadable envelope is not an append this reading may absorb
  }
};

/**
 * ONE READING PER RECORD, HELD.
 *
 * `metadataOf` (serve-verb.ts) already does this for a handful of chain-only scalars and discards
 * the fold it computed to get them -- deliberately: those scalars (signed/regime/recordId/
 * birthSalt) come from `classifyRecord` alone and must never need a full document to answer
 * (Task 4 found out why the hard way -- see that function's own comment). This holds the fold AND
 * the document too, for the callers that actually need the document: `dispatchLanded` and the MCP
 * `zettel_read` tool (`mcp-tools.ts`), wired in Task 4.
 *
 * Invalidation is `landedStateOf`'s count, and the claim that makes it complete is that file's
 * own: "File contents are immutable; a count change is therefore the complete invalidation
 * signal." Its limit — a 1:1 content swap at equal count — is accepted in the spec, bounded by
 * the fact that this delays RE-verification and never weakens it: the next append moves the
 * count and the chain is folded in full.
 *
 * A MISS IS NOT ALWAYS A REBUILD. When the change is a pure APPEND — the count went up, every
 * held identity is still on disk, every new transaction sorts strictly above the held high key,
 * and none of them carries a grant or a revoke — the tail is applied onto the document already
 * held rather than replayed from the base. The chain is still folded in full every time; what is
 * saved is the base deserialization and the re-application of everything already absorbed. See
 * `appendOnly` and `grow` below; that is what `tails` counts, against `rebuilds`. Everything else
 * rebuilds, because the cost of a wrong rebuild is one fold and the cost of a wrong append is a
 * document no replica agrees with.
 *
 * SO THE FOLD COUNT NO LONGER DISTINGUISHES THE TWO PATHS — both cost one `classifyRecord`. A
 * test that wants to know which path ran must read `stats().tails` against `stats().rebuilds`.
 *
 * A DIRECTORY WITH NO `txns/` AT ALL reads as `landedStateOf === -1` for every such directory,
 * indistinguishable from one another by that count alone. This cache does not special-case it:
 * `openRecord` still runs (and still answers, or still throws, exactly as it would uncached), the
 * reading is still held and served on a second call to the SAME directory, and eviction still
 * applies. The only property this cache promises — never serving a reading whose landed count has
 * changed for the SAME `dir` key — continues to hold, because the count for that one directory
 * cannot go from -1 to anything else without `txns/` coming into existence, which is itself a
 * count change away from -1. Two different directories that both lack `txns/` are simply two
 * different cache keys that happen to share a landed number, the same as any other collision the
 * `dir` key itself already prevents.
 */
export const createRecordReadings = (opts: {
  readonly keysRoot?: string;
  readonly stateRoot?: string;
  readonly budget?: number;
  readonly warn?: Warn;
}): RecordReadings => {
  const held = new Map<string, Reading>(); // insertion order === least-recently-read
  let rebuilds = 0;
  let tails = 0;
  let hits = 0;
  const budget = opts.budget ?? DEFAULT_BUDGET;

  const evict = (): void => {
    let total = 0;
    for (const r of held.values()) total += r.txns.length;
    for (const [dir, r] of held) {
      if (total <= budget) break;
      total -= r.txns.length;
      held.delete(dir);
    }
  };

  const rebuild = (dir: string, landed: number): Reading => {
    rebuilds++;
    const open = openRecord(dir, { keysRoot: opts.keysRoot, stateRoot: opts.stateRoot, warn: opts.warn });
    const r: Reading = {
      landed, txns: open.txns, baseJson: open.baseJson, cls: open.cls, doc: open.doc,
      sealedAbsent: open.sealedAbsent,
    };
    held.delete(dir);
    held.set(dir, r);
    evict();
    return r;
  };

  /**
   * The held reading, moved forward over a pure append — or `null`, meaning rebuild.
   *
   * THE CHAIN IS RE-FOLDED, AND THE DOCUMENT IS NOT. That division is the whole of this function,
   * and the pairing is deliberate:
   *
   *   - **Fold, every time.** Validation is a property of the log as it now stands, and only the
   *     fold knows §3a. Carrying the previous fold is what left the verification bypass this
   *     round closed — see `appendOnly`'s note. So `grow` costs exactly the same ONE
   *     `classifyRecord` a rebuild costs; `tails` and `rebuilds` are what tell the two apart now,
   *     not the fold count.
   *   - **Never re-apply.** What `grow` actually saves is deserializing the base (186ms on a
   *     2955-transaction record, measured) and re-applying every transaction already absorbed.
   *     A keystroke costs `readDir` + fold + apply-one instead of `readDir` + fold + apply-all,
   *     and it composes with the snapshot rather than competing with it.
   *
   * Recovering the zero-fold property would mean verifying the tail here instead of folding, which
   * is a security-sensitive re-implementation of §3a and is Julian's call, not this function's.
   */
  const grow = (dir: string, landed: number, hit: Reading): Reading | null => {
    const { txns } = readDir(dir);
    const fresh = appendOnly(hit, txns);
    if (fresh === null) return null;
    // THE FRESH FOLD, over the log as it now stands — so its `quarantined` list covers the very
    // files about to be applied. `openRecord` computes exactly this one for a rebuild.
    const cls = classifyRecord(txns);
    // THE CHAIN IS THE WHOLE LOG, the apply-set is the tail alone. `applyOnto`'s own note owns
    // that rule; naming it here too because the two arguments read alike at the call site.
    const applied = applyOnto(hit.doc, fresh, cls, txns, dir, { keysRoot: opts.keysRoot, warn: opts.warn });
    tails++;
    const grown: Reading = {
      landed,
      txns,
      baseJson: hit.baseJson,
      cls,
      doc: applied.doc,
      // MERGED, NEVER REPLACED. `applyOnto` reports absences for the TAIL only, so a grown
      // reading's absences are the held reading's plus the tail's. Assigning `applied.sealedAbsent`
      // alone would silently drop every absence already absorbed — and `mcp-tools.ts` reports this
      // list to callers as "sealed to others", so the loss would show up as a record quietly
      // claiming to be fully readable.
      sealedAbsent: [...hit.sealedAbsent, ...applied.sealedAbsent],
    };
    held.delete(dir);
    held.set(dir, grown);
    evict();
    return grown;
  };

  const of = (dir: string): Reading => {
    const landed = landedStateOf(dir);
    const hit = held.get(dir);
    if (hit !== undefined && hit.landed === landed) {
      hits++;
      held.delete(dir);
      held.set(dir, hit); // touch for recency
      return hit;
    }
    if (hit !== undefined) {
      const grown = grow(dir, landed, hit);
      if (grown !== null) return grown;
    }
    return rebuild(dir, landed);
  };

  const forget = (dir: string): void => { held.delete(dir); };

  const stats = (): ReadingStats => {
    let txnsHeld = 0;
    for (const r of held.values()) txnsHeld += r.txns.length;
    return { held: held.size, txns: txnsHeld, rebuilds, tails, hits };
  };

  return { of, forget, stats };
};
