import type { RecordClass, SealedAbsence, TxnFile } from "@zettel/collaboration";
import type { Doc } from "@zettel/model";
import { landedStateOf } from "./landed-state.ts";
import { openRecord } from "./open-record.ts";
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
 * STAGE ONE (this file): every miss is a full rebuild from `openRecord`. There is no incremental
 * fold here yet — that is Task 5's `tails` counter to grow into. `tails` is declared and returned
 * now, always zero, so `ReadingStats`'s shape does not change out from under Task 4's host wiring
 * when stage two lands.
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
  const tails = 0;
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

  const of = (dir: string): Reading => {
    const landed = landedStateOf(dir);
    const hit = held.get(dir);
    if (hit !== undefined && hit.landed === landed) {
      hits++;
      held.delete(dir);
      held.set(dir, hit); // touch for recency
      return hit;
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
