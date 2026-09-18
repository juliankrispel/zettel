// ONE READER FOR EVERY READ PATH (spec §8.1, §8.2).
//
// Before this module, every CLI and MCP read said `loadDoc(readDir(dir))` in its own words. A
// sealed record cannot be read that way — it needs an unsealer built from the keystore — and a
// reader that forgot to build one would not fail loudly, it would throw doc-dir's internal
// "a sealed record needs an unsealer" at whatever surface happened to call it. So there is now
// exactly ONE place that turns a directory into a document, and exactly one place that builds an
// unsealer. `read-record.test.ts` gates that structurally: no file under `src/` but this one may
// call `loadDoc` OR IMPORT IT (an alias defeats a call-site pattern; the import arm is what
// actually closes the class).
//
// WHAT THIS IS NOT, YET: `new Client(agent, baseJson, txns)` replays the same files into a Doc
// without passing through here -- `clientFor` in `index.ts` and `mcp-tools.ts`, and the write
// doors behind them. Those readings are routed through UNSEALED VIEWS by the doors slice (Task
// 10, spec §8.1/§8.3), not by this module; until then a sealed record reaches them unread. Named
// here so the gate's silence about them is a decision on the record, not an oversight.
//
// The refusal is spec §8.2's sentence, verbatim from `sentences.ts` — never paraphrased here.
import type { Doc } from "@zettel/model";
import {
  classifyRecord, loadDoc, noKeyToReadSentence, parseAnyTxn, seatAvatarsOfEnvelopes,
  type AvatarClaimSource, type LoadSkip, type TxnEnvelopeV2, type QuarantinedTxn, type RecordClass, type SealedAbsence, type TxnFile,
  type Unsealer,
} from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { unsealerFrom, type Warn } from "./epoch-keys.ts";

export interface ReadRecord {
  readonly doc: Doc;
  readonly txns: readonly TxnFile[];
  readonly baseJson: string;
  readonly cls: RecordClass;
  /** Files this reader holds no wrap for — "sealed to others" (spec §4.6). Empty for every clear
   *  and unsigned record, and for a sealed one this reader holds every epoch of. Never a failure:
   *  the fold saw these files, the projection did not. */
  readonly sealedAbsent: readonly SealedAbsence[];
}

export interface ReadOpts {
  /** The keystore (spec §5). Absent means "this reader has no keys in reach" — legitimate for a
   *  clear or unsigned record, which never consults it, and a REFUSAL for a sealed one. */
  readonly keysRoot?: string;
  readonly onQuarantine?: (bad: readonly QuarantinedTxn[]) => void;
  readonly onSkips?: (skips: readonly LoadSkip[]) => void;
  /** Where a wrap that will not open is reported (see `epoch-keys.ts`). Default `console.warn`. */
  readonly warn?: Warn;
}

/**
 * Read a record directory into a document.
 *
 * A clear or unsigned record NEVER touches the keystore — not even to check that `keysRoot`
 * exists — so a caller with no keys in reach (a child process, a test, a verb on someone else's
 * unsigned directory) passes none and reads exactly as it always has.
 *
 * A sealed record with no readable seat refuses by name, before any reading: spec §8.2's
 * sentence, which names the record and the two doors that do work. It never falls back to a
 * ciphertext reading — there is no such reading.
 */
export const readRecord = (dir: string, opts: ReadOpts = {}): ReadRecord => {
  const { baseJson, txns } = readDir(dir);
  return { baseJson, txns, ...replayRecord(baseJson, txns, dir, opts) };
};

/**
 * `readRecord`'s body, over bytes already in hand — for the two readers that replay a SUBSET of a
 * record's transactions rather than the directory as it stands (`since.ts`'s before-image,
 * `structured-writes.ts`'s frozen reading). They cannot call `readRecord`, because the subset is
 * the whole point; they must not call `loadDoc`, because then the unsealer would be built in two
 * places. `subject` is what the refusal names — the record's directory, wherever the caller knows
 * it.
 */
export const replayRecord = (
  baseJson: string,
  txns: readonly TxnFile[],
  subject: string,
  opts: ReadOpts = {},
): { readonly doc: Doc; readonly cls: RecordClass; readonly sealedAbsent: readonly SealedAbsence[] } => {
  const cls = classifyRecord(txns);
  const sealedAbsent: SealedAbsence[] = [];
  // Read `cls.salt` off the narrowed value rather than re-reading it inside the branch: it is
  // `string | null` on the signed arm, and a sealed record always carries one
  // (`isFoundingSelfGrant` proves that at birth), so a null here would be a defect, not a regime.
  const salt = cls.kind === "signed" && cls.regime === "sealed" ? cls.salt : null;
  let seal: { readonly unseal: Unsealer; readonly onSealed: (a: readonly SealedAbsence[]) => void } | undefined;
  if (cls.kind === "signed" && cls.regime === "sealed" && salt !== null) {
    const unseal = opts.keysRoot === undefined
      ? null
      : unsealerFrom(cls, salt, txns, opts.keysRoot, opts.warn);
    if (unseal === null) throw new Error(noKeyToReadSentence(subject));
    seal = { unseal, onSealed: (absent) => { sealedAbsent.push(...absent); } };
  }
  const doc = loadDoc(baseJson, txns, opts.onQuarantine, opts.onSkips, seal);
  return { doc, cls, sealedAbsent };
};

/**
 * The record's current picture claim for `seat` (ADR 030), `""` when it holds none -- read over
 * the seat's OWN files only, a sealed one unsealed with this keystore. It lives here because this
 * is the one module that builds an unsealer. A sealed file this host cannot open reads as no claim,
 * which at worst makes the door restamp a picture, never skip one. Never throws.
 */
export const seatAvatarReading = (txns: readonly TxnFile[], seat: string, keysRoot: string): string => {
  const own = txns.flatMap((f) => {
    try {
      const env = parseAnyTxn(f.json);
      return env.agent === seat ? [{ f, env }] : [];
    } catch { return []; }
  });
  let unseal: Unsealer | null = null;
  if (own.some(({ env }) => env.tv === 2)) {
    const cls = classifyRecord(txns);
    if (cls.kind === "signed" && cls.regime === "sealed" && cls.salt !== null) {
      unseal = unsealerFrom(cls, cls.salt, txns, keysRoot, () => {});
    }
  }
  const claims: AvatarClaimSource[] = own.flatMap(({ f, env }) => {
    if (env.tv !== 2) return [env];
    let meta: object | null = null;
    try { meta = unseal?.unsealTxn(env as TxnEnvelopeV2, f.name)?.meta ?? null; } catch { meta = null; }
    return meta === null ? [] : [{ agent: env.agent, seq: env.seq, range: env.range, meta }];
  });
  return seatAvatarsOfEnvelopes(claims).get(seat) ?? "";
};
