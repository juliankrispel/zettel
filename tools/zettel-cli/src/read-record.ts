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
  classifyRecord, loadDoc, loadOnto, noKeyToReadSentence, parseAnyTxn, seatAvatarsOfEnvelopes,
  txnUnsealerOf,
  type AvatarClaimSource, type LoadSkip, type TxnEnvelopeV2, type QuarantinedTxn, type RecordClass, type SealedAbsence,
  type SealedReplay, type TxnFile, type Unsealer,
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
 * THE RECORD'S UNSEALER, FOR THE ONE CALLER OUTSIDE A REPLAY THAT NEEDS ONE.
 *
 * `read-record.test.ts` gates this module as the only place an unsealer is BUILT, and the gate is
 * right: two construction sites are two answers to "which seats can this process read as", and the
 * memo `loadDoc` keeps is keyed on the READING IDENTITY (`epoch-keys.ts:129-137`), so a second ring
 * over the same bytes is a second cache identity for the same reader.
 *
 * The snapshot cache needs one, because it seals its base under the record's own regime. It asks
 * here rather than building its own — which is exactly what the gate caught it doing.
 *
 * Returns null when the record is not sealed (nothing to unseal) or when no held seat can open it.
 */
export const unsealerOver = (
  cls: RecordClass, txns: readonly TxnFile[], keysRoot: string, warn: Warn = () => {},
): Unsealer | null => {
  if (cls.kind !== "signed" || cls.regime !== "sealed" || cls.salt === null) return null;
  return unsealerFrom(cls, cls.salt, txns, keysRoot, warn);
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
  // VALIDATE OVER THE LOG, APPLY WHAT YOU WERE GIVEN. The composition is the whole of this
  // function now; `applyFrom` below holds what used to be inline here.
  const cls = classifyRecord(txns);
  return { ...applyFrom(baseJson, txns, cls, txns, subject, opts), cls };
};

/**
 * Apply `apply`'s transactions onto `baseJson`, under a classification computed elsewhere.
 *
 * The split exists because **validation and application are not the same question**. The signature
 * chain is rooted in the founding self-grant, which lives in the transactions, so validation needs
 * the WHOLE log; applying a document's state forward needs only the transactions not yet applied.
 * Before this, both came from one `classifyRecord(txns)` call, so a tail-only replay classified the
 * tail, found no birth, and withheld everything — six real records replayed to the wrong document
 * that way (`dfc117a3`).
 *
 * `chain` is the full log, used ONLY to build the key ring and to vouch for `cls`; nothing in it is
 * applied unless it is also in `apply`. `cls` must have been computed over `chain`, and callers are
 * gated by `read-record.test.ts` for exactly that reason: a classification from a caller that
 * cannot vouch for it is a second source of truth for who may write.
 */
export const applyFrom = (
  baseJson: string,
  apply: readonly TxnFile[],
  cls: RecordClass,
  chain: readonly TxnFile[],
  subject: string,
  opts: ReadOpts = {},
  /** `baseJson` is a SNAPSHOT's base -- already plaintext, even on a sealed record. See
   *  `loadDoc`'s own parameter note; this is the only place it is ever set. */
  basePlaintext = false,
): { readonly doc: Doc; readonly sealedAbsent: readonly SealedAbsence[] } => {
  const sealedAbsent: SealedAbsence[] = [];
  // Read `cls.salt` off the narrowed value rather than re-reading it inside the branch: it is
  // `string | null` on the signed arm, and a sealed record always carries one
  // (`isFoundingSelfGrant` proves that at birth), so a null here would be a defect, not a regime.
  const salt = cls.kind === "signed" && cls.regime === "sealed" ? cls.salt : null;
  let seal: { readonly unseal: Unsealer; readonly onSealed: (a: readonly SealedAbsence[]) => void } | undefined;
  if (cls.kind === "signed" && cls.regime === "sealed" && salt !== null) {
    const unseal = opts.keysRoot === undefined
      ? null
      // THE KEY RING IS BUILT FROM THE WHOLE LOG, not from what is being applied. Epoch mints and
      // grants may sit anywhere in a record's history, so a ring folded from a tail alone would be
      // missing the key its own transactions were sealed under.
      : unsealerFrom(cls, salt, chain, opts.keysRoot, opts.warn);
    if (unseal === null) throw new Error(noKeyToReadSentence(subject));
    seal = { unseal, onSealed: (absent) => { sealedAbsent.push(...absent); } };
  }
  // `cls` is handed through so `loadDoc` does not re-classify what it was given. This is the ONLY
  // call site allowed to pass it; see the parameter's own note in doc-dir.ts.
  const doc = loadDoc(baseJson, apply, opts.onQuarantine, opts.onSkips, seal, cls, basePlaintext);
  return { doc, sealedAbsent };
};

/**
 * `applyFrom`, entered one step later: the caller already holds the document.
 *
 * The reason this exists is cost, and it is measured: `applyFrom` deserializes its `baseJson`, and
 * on a 2955-transaction record that is 186ms — most of what applying a one-transaction tail is
 * trying to save.
 *
 * There is no `basePlaintext` here, because the question it answers cannot arise: that flag tells
 * `loadDoc` whether the BYTES it was handed are a sealed envelope or already-plaintext, and a
 * caller handing over a `Doc` has answered it by construction. Everything else is `applyFrom`'s —
 * including the rule that THE KEY RING IS BUILT FROM THE WHOLE CHAIN, never from `apply`.
 */
export const applyOnto = (
  doc: Doc,
  apply: readonly TxnFile[],
  cls: RecordClass,
  chain: readonly TxnFile[],
  subject: string,
  opts: ReadOpts = {},
): { readonly doc: Doc; readonly sealedAbsent: readonly SealedAbsence[] } => {
  const sealedAbsent: SealedAbsence[] = [];
  const salt = cls.kind === "signed" && cls.regime === "sealed" ? cls.salt : null;
  let seal: SealedReplay | undefined;
  if (cls.kind === "signed" && cls.regime === "sealed" && salt !== null) {
    const unseal = opts.keysRoot === undefined
      ? null
      : unsealerFrom(cls, salt, chain, opts.keysRoot, opts.warn);
    if (unseal === null) throw new Error(noKeyToReadSentence(subject));
    seal = {
      unseal,
      onSealed: (absent) => { sealedAbsent.push(...absent); },
      // The REAL unsealer, always, and `SealedReplay` is why it cannot be forgotten. `loadDoc`'s
      // synthetic `() => null` exists for one case — a base this reader could not open — and that
      // case cannot reach here: the caller is holding the opened document. There are no
      // `baseAbsences` for the same reason.
      unsealOf: txnUnsealerOf(unseal),
    };
  }
  const next = loadOnto(doc, apply, opts.onQuarantine, opts.onSkips, seal, cls);
  return { doc: next, sealedAbsent };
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
