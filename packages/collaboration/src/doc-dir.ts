import { createHash } from "node:crypto";
import { deserialize, serialize, apply, doc as emptyDocOf, type Doc, type AgentId, type Skip, type Op } from "@zettel/model";
import { txnFromJson, type TxnMeta } from "./txn-io.ts";
import { classifyRecord, clearEnvelopeOf, parseAnyTxn, type AnyEnvelope, type RecordClass, type TxnEnvelopeV2 } from "./identity.ts";
import { parseSealedBase, BASE_FILE_NAME } from "./seal.ts";
import { compareOrder } from "@zettel/editor-core";
import { orderKeyOf } from "./txn-identity.js";

// Load a doc directory (base.json + txn files) into a live Doc by CANONICAL-ORDER
// REPLAY: the txn set is sorted by a deterministic total order — (agent, from-counter) —
// and applied from the base in that order. Because the order is a pure function of the
// txn set (never of arrival order), every replica that has seen the same files converges
// to a byte-identical Doc regardless of the order the files arrived — the sneakernet
// § 3 property, implemented as a total-order replay. (The model's `rebase` gives finer
// causal interleaving; the prototype does not need it for convergence, only determinism.)

export interface TxnFile {
  readonly name: string; // <agent>.<counter-range>.json
  readonly json: string;
}

interface Loaded {
  readonly env: AnyEnvelope;
  readonly name: string;
  readonly json: string;
}

// The canonical replay order: Lamport `seq` first (so a reply always replays AFTER the
// comment that created its thread — causal consistency), then agent, then the batch's first
// counter (numeric — filename STRING order would misorder "10-" before "5-"). A pure
// function of the txn set, so every replica converges regardless of arrival order.
// Since 2026-09-25 this is not defined here. `compareOrder` (@zettel/editor-core) is the one
// comparator and `orderKeyOf` the one adapter; the copy that used to sit here agreed with the
// Store's by comment, which is the weakest form of agreement there is.
const orderKey = (a: Loaded, b: Loaded): number =>
  compareOrder(orderKeyOf(a.env), orderKeyOf(b.env));

// A txn file the loader refused to apply, and why. A record must not be hostage to its worst letter:
// one hand-forged file (the live incident: a delete-splice missing its `livenessId`, which makes
// `apply` throw) once bricked `loadDoc` for every reader. `loadDoc` now QUARANTINES such files
// instead — skips them, surfaces them by name, and loads the doc from everything valid.
export interface QuarantinedTxn {
  readonly name: string;
  readonly reason: string;
}

const reasonOf = (e: unknown): string => e instanceof Error ? e.message : String(e);

// Default surface for quarantined files: a single console.warn naming each one. Callers that want to
// render or collect them (a UI banner, a CLI stderr line, a test assertion) pass their own callback.
const warnQuarantine = (bad: readonly QuarantinedTxn[]): void => {
  console.warn(`loadDoc: quarantined ${bad.length} unloadable txn file(s):\n` + bad.map((b) => `  - ${b.name}: ${b.reason}`).join("\n"));
};

// A skip carries WHICH FILE it came from, which `Skip` alone cannot know — the model reports per
// op, the loader is the layer that knows the op's provenance. Kept distinct from QuarantinedTxn on
// purpose: a quarantined file is corrupt or hostile and its contents never applied; a skip is a
// LOCAL CAPABILITY GAP — the file was fine, this reader simply cannot interpret one of its ops.
// Filing the second under the first would mislabel a missing `registerCommentIsland()` call as a
// damaged record.
export interface LoadSkip extends Skip {
  readonly file: string;
}

// Default surface for skips: one aggregated console.warn, counted by code. Aggregated rather than
// per-skip because a replay of a long record can hit the same capability gap on every txn, and a
// thousand identical lines is a way of being silent.
const warnSkips = (skips: readonly LoadSkip[]): void => {
  const byCode = new Map<string, number>();
  for (const s of skips) byCode.set(s.code, (byCode.get(s.code) ?? 0) + 1);
  const summary = [...byCode].map(([code, n]) => `${n} ${code}`).join(", ");
  console.warn(`loadDoc: ${skips.length} op(s) skipped: ${summary}`);
};

// The E2EE unsealer (spec §8.1): `loadDoc` never touches a key itself — it is handed one of
// these, backed by the caller's keystore, the same injection idiom as `signedOf`/`acceptTxn`. A
// `null` from either method is a NAMED ABSENCE ("this reader holds no wrap for the file's
// epoch"), never an error — the fold still sees the file, the projection just doesn't (spec
// §4.6). A THROW is a real failure (a tag/auth mismatch: the bytes don't decrypt under the key
// this reader DOES hold) and is the loader's cue to quarantine the file instead.
//
// `reader` (fix 1, task-6 review): a fingerprint of the reading seat plus its box public key
// (e.g. `${seat}:${sha256(boxPublicKey)}`), supplied by whoever builds the `Unsealer` — Task 8's
// keystore. The per-process memo below is keyed on it: ONE PROCESS CAN HOLD MANY SEATS' KEYS (a
// host with several seats' keystores, or a tracer running several hosts in one process), so
// keying the memo on the sealed bytes alone would let a reader with no wrap for a file be served
// another reader's cached plaintext for the SAME bytes instead of the `SealedAbsence` it should
// see. `reader` is what keeps the cache from crossing that boundary.
export interface Unsealer {
  readonly reader: string;
  readonly unsealTxn: (env: TxnEnvelopeV2, name: string) => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null;
  readonly unsealBase: (sealedBaseJson: string) => string | null;
}

// A file this reader holds no wrap for — sealed to others (spec §4.6). Carries the epoch so a
// caller can render "sealed to others (epoch <name>)" without re-parsing the envelope.
export interface SealedAbsence {
  readonly name: string;
  readonly epoch: string;
}

// Unsealed plaintext is memoized on the READER plus the sealed bytes' hash, for the process's
// life, so a second read of the same file BY THE SAME READER never decrypts twice (spec §8.1,
// §10's cost gate — a COUNT gate, never a duration: `unsealCountForTests` is the instrument the
// gate reads). Keyed by `reader` **and** name **and** content hash (fix 1, task-6 review): keying
// on bytes alone let one reader's successful plaintext be served to a DIFFERENT reader asking
// about the identical bytes — invisible in a single-seat process, but real wherever one process
// holds more than one seat's keys (a multi-seat host, or a tracer running several hosts in one
// process), where it would silently substitute another reader's plaintext for the `SealedAbsence`
// this reader should see. Bounded to MEMO_MAX entries (oldest insertion evicted first, a plain
// FIFO — this is a process-life cache for a read path, not an LRU worth the bookkeeping) so a
// host that churns through many records/readers never grows this without limit.
//
// Sealed-to-others (`null`) results are deliberately NOT memoized: a later grant/heal can make a
// previously-unreadable file readable to the SAME reader, and a cached `null` would hide that. A
// tag failure (the real unsealer throwing) is likewise never memoized — it isn't a value to
// remember, and the throw already becomes a quarantine at the call site.
type MemoValue =
  | { readonly kind: "txn"; readonly meta: TxnMeta; readonly ops: readonly Op[] }
  | { readonly kind: "base"; readonly text: string };
// ponytail: bounded FIFO; evicted files decrypt again. Use a byte budget if large histories need it.
const MEMO_MAX = 4096;
const unsealMemo = new Map<string, MemoValue>();
let unsealCount = 0;
/** Test-only instrument for spec §10's cost gate: how many times this process has actually
 * INVOKED the injected unsealer — every call, not just the ones that return a value (a `null`
 * "sealed to others" answer is a real invocation too; only a memo HIT, which never calls the
 * injected unsealer at all, is free and leaves this unchanged). */
export const unsealCountForTests = (): number => unsealCount;

const memoKey = (reader: string, name: string, json: string): string =>
  `${reader}\n${name}\n${createHash("sha256").update(json).digest("hex")}`;

const memoRemember = (key: string, value: MemoValue): void => {
  if (!unsealMemo.has(key) && unsealMemo.size >= MEMO_MAX) {
    const oldest = unsealMemo.keys().next().value;
    if (oldest !== undefined) unsealMemo.delete(oldest);
  }
  unsealMemo.set(key, value);
};

// The base's cached-or-real unseal. A throw from `real` (the injected `unsealBase`) is not
// expected — the interface promises `string | null`, never a throw — and is left to propagate:
// a base that fails to unseal in a way its own type can't express is a defect worth a hard stop,
// not a quarantine (there is no "quarantine the base" surface). `unsealCount` bumps on every
// actual CALL to `real` (memo hits never call it at all), whether it returns text or `null`.
export const unsealBaseCached = (reader: string, name: string, json: string, real: () => string | null): string | null => {
  const key = memoKey(reader, name, json);
  const cached = unsealMemo.get(key);
  if (cached !== undefined && cached.kind === "base") return cached.text;
  unsealCount++;
  const text = real();
  if (text === null) return null;
  memoRemember(key, { kind: "base", text });
  return text;
};

// A transaction's cached-or-real unseal. `real` may THROW (a tag/auth failure) — that propagates
// to the caller uncaught, exactly like `real()` returning null propagates a plain `null`; neither
// path touches the memo, but BOTH count as an invocation (the counter bumps before `real` runs,
// so it is charged even when `real` throws).
export const unsealTxnCached = (
  reader: string, name: string, json: string, real: () => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null,
): { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null => {
  const key = memoKey(reader, name, json);
  const cached = unsealMemo.get(key);
  if (cached !== undefined && cached.kind === "txn") return { meta: cached.meta, ops: cached.ops };
  unsealCount++;
  const result = real();
  if (result === null) return null;
  memoRemember(key, { kind: "txn", meta: result.meta, ops: result.ops });
  return result;
};

// Phase 1 (parse) + phase 2 (apply), shared by every branch of the trichotomy below. `parse`
// decides which envelope dialect a file may declare (`txnFromJson`, tv:0 only, for the unsigned
// path; `parseAnyTxn`, tv:0 or tv:1, for the signed path's already-chain-valid files) — everything
// else (canonical-order sort, quarantine-on-throw, skip-buffering) is identical so the two paths
// cannot silently diverge from each other. Applies `{ ops: env.ops, meta: env.meta }` — for a
// `TxnEnvelopeV1` this is the whole point of the trichotomy (spec §4): the Transaction the model
// ever sees carries no `key`, `grant`, or `sig`, exactly as a tv:0 Transaction always has.
//
// A file whose bytes are not a valid envelope is quarantined before it can order (phase 1). A
// well-formed envelope whose ops throw (the missing-livenessId forgery, a bad reference, any
// hostile shape) is quarantined at the point of failure (phase 2); the doc keeps the runs it had,
// and later valid txns still apply. An op that applies cleanly but that this reader cannot fully
// interpret (an unregistered island type, a dangling id) is a SKIP, not a quarantine — the file
// was fine, collected per-file and reported once the whole replay is finished.
//
// `onSkip` fires as a side effect DURING the per-op fold `apply` runs (skip.ts's contract is
// per-op, not per-transaction) — so a skip from an EARLIER op in a transaction is already recorded
// before a LATER op in that same transaction throws and the whole transaction is quarantined. A
// skip merged straight into the record-wide list would then describe an op that never took effect:
// the file is reported BOTH as fully rejected (quarantined) AND as a local capability gap
// (skipped) for one of its ops, which is a false statement about what happened. So each
// transaction's skips are buffered in `fileSkips` (fresh per `apply` call, never shared across
// files) and are only folded into the record-wide `skips` once `apply` RETURNS — i.e. once that
// transaction is known to have actually applied. A throw discards `fileSkips` along with the
// transaction: it never applied, so it has nothing to confess.
// `unsealOf`, present only on a sealed record's replay, is where a `tv:2` envelope's `ops`/`meta`
// come from — everything else (`tv:0`/`tv:1`) still goes through `clearEnvelopeOf` exactly as
// before. It may return `null` (sealed to others — buffered into `sealed`, the file contributes
// nothing and replay moves on) or throw (a tag/auth failure — caught by the SAME per-file
// try/catch that already turns an `apply` throw into a quarantine, so a corrupt-to-this-reader
// file is quarantined with the crypto library's own message, never silently dropped).
const replay = (
  base: Doc,
  files: readonly TxnFile[],
  parse: (json: string) => AnyEnvelope,
  unsealOf?: (env: TxnEnvelopeV2, name: string, json: string) => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null,
): {
  readonly doc: Doc;
  readonly quarantined: readonly QuarantinedTxn[];
  readonly skips: readonly LoadSkip[];
  readonly sealed: readonly SealedAbsence[];
} => {
  const quarantined: QuarantinedTxn[] = [];
  const loaded: Loaded[] = [];
  for (const t of files) {
    try { loaded.push({ env: parse(t.json), name: t.name, json: t.json }); }
    catch (e) { quarantined.push({ name: t.name, reason: reasonOf(e) }); }
  }
  loaded.sort(orderKey);
  const skips: LoadSkip[] = [];
  const sealed: SealedAbsence[] = [];
  let doc = base;
  for (const l of loaded) {
    const fileSkips: LoadSkip[] = [];
    try {
      let resolved: { readonly meta: TxnMeta; readonly ops: readonly Op[] };
      if (l.env.tv === 2) {
        if (unsealOf === undefined) throw new Error("doc-dir: a sealed transaction reached replay without an unsealer");
        const r = unsealOf(l.env, l.name, l.json);
        if (r === null) { sealed.push({ name: l.name, epoch: l.env.epoch }); continue; }
        resolved = r;
      } else {
        resolved = clearEnvelopeOf(l.env);
      }
      doc = apply(doc, { ops: resolved.ops, meta: resolved.meta }, (s) => fileSkips.push({ ...s, file: l.name }));
      skips.push(...fileSkips);
    } catch (e) {
      quarantined.push({ name: l.name, reason: reasonOf(e) });
    }
  }
  return { doc, quarantined, skips, sealed };
};

// The two doors below (`loadDoc`, `loadOnto`) differ only in where their base came from, so the
// verdicts they share are stated once here rather than twice in parallel.

// ABSENCE REFUSES: a sealed record with no unsealer has no reading to fall back to — not a
// ciphertext one, and not the bare base. Both doors say it, in one wording.
const NEEDS_UNSEALER = "doc-dir: a sealed record needs an unsealer";

// The malformed-signed verdict (spec §2, case 2): the founding self-grant is tampered or missing,
// so nothing is chain-valid, nothing applies, and every withheld file is reported under the fold's
// one storm reason. The base is the ONLY thing the two doors differ on, and it is the caller's.
const reportMalformed = (
  classified: Extract<RecordClass, { kind: "malformed-signed" }>,
  onQuarantine: (bad: readonly QuarantinedTxn[]) => void,
): void => {
  const bad = classified.withheld.map((name) => ({ name, reason: classified.reason }));
  if (bad.length > 0) onQuarantine(bad);
};

/**
 * The REAL per-file unsealer `replay` consults for `tv:2` files — an `Unsealer` wrapped in the
 * reading-identity memo. Not a second construction site: `unsealerFrom` builds the ring, this only
 * dresses one for `replay`. Named so the two branches that want it and the one branch that
 * deliberately wants a synthetic `() => null` instead are visibly different choices.
 */
export const txnUnsealerOf = (
  unseal: Unsealer,
): ((env: TxnEnvelopeV2, name: string, json: string) => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null) =>
  (env, name, json) => unsealTxnCached(unseal.reader, name, json, () => unseal.unsealTxn(env, name));

// Load base.json + txn files into a Doc by canonical-order replay. Before anything else, classify
// the whole txn set by signedness (spec §2's trichotomy, `classifyRecord`) and route:
//
//   - malformed-signed (case 2) — the founding self-grant is tampered or missing. Nothing here is
//     chain-valid, so nothing applies: every file is quarantined under the fold's one storm
//     reason, and the doc is the bare base. No parse/apply phase runs at all.
//   - signed (case 1) — only `classified.valid` files proceed; everything else quarantines with
//     the fold's own reason (bad signature, unauthorized key, a rank/self-grant/one-key-per-seat
//     violation) — this loader adds no new reasons for a file the fold already rejected. The
//     surviving files parse via `parseAnyTxn` (tv:1, already signature-verified by the fold) and
//     apply exactly like any other transaction.
//   - unsigned (case 3) — today's behavior, byte-identical: `classified.skipped` names only a
//     smuggled `tv:1` file (or, when no file at all could found a record, every unparseable file)
//     — never a `tv:0` file. Those names are excluded and quarantined with the fold's own receipt;
//     everything else replays through the SAME `txnFromJson`-only parse this function has always
//     used, so every existing quarantine test's malformed/hostile tv:0 files hit the identical
//     parse/apply phase they always did.
//
// Quarantine stays a clean, deterministic skip either way: every replica rejects the SAME files by
// the SAME rule and applies the SAME valid subset in the SAME canonical order, so the loaded doc
// stays convergent. A bad file therefore warns, never bricks. Warnings go to `onQuarantine`
// (default: a console.warn naming every skipped file).
//
// A fifth, OPTIONAL argument (spec §8.1): `seal.unseal` is an injected `Unsealer`, the same
// injection idiom `signedOf`/`acceptTxn` already use so this package stays `node:crypto`-only —
// the butler that calls `loadDoc` never has to depend on it. It is consulted for exactly one
// case: `classified.kind === "signed" && classified.regime === "sealed"`. Every other regime
// (`clear`, `unsigned`) never references `seal` at all — not even to check it is `undefined` —
// which is what makes it safe for a caller who does not have a sealed record to hand to omit it,
// or to hand one whose methods throw: they are simply never called (house law: absence refuses,
// it never substitutes — here the *absence of sealing* is what makes `seal` irrelevant, not a
// fallback path that quietly ignores it). ABSENCE REFUSES the other way too: a sealed record
// with no `seal` argument throws rather than silently returning the bare (still-ciphertext)
// base — there is no reading to fall back to.
export const loadDoc = (
  baseJson: string,
  txns: readonly TxnFile[],
  onQuarantine: (bad: readonly QuarantinedTxn[]) => void = warnQuarantine,
  onSkips: (skips: readonly LoadSkip[]) => void = warnSkips,
  seal?: { readonly unseal: Unsealer; readonly onSealed?: (absent: readonly SealedAbsence[]) => void },
  /**
   * A classification computed over a DIFFERENT (larger) set of transactions than the ones being
   * applied -- the whole log, when `txns` here is only a tail.
   *
   * Validation and application are not the same question. The signature chain is rooted in the
   * founding self-grant, which lives in the transactions; classify a tail alone and there is no
   * birth to trust, so every transaction is withheld. Not hypothetical: six real records replayed
   * to the wrong document that way before this parameter existed (`dfc117a3`).
   *
   * PASSED FROM `read-record.ts` AND NOWHERE ELSE, gated by token in `read-record.test.ts`. A
   * classification arriving from a caller that cannot vouch for it is a second source of truth for
   * who may write -- the one thing a cache must never become.
   */
  precomputed?: RecordClass,
  /**
   * The base handed in is ALREADY PLAINTEXT, even though this record is sealed.
   *
   * True for exactly one caller: a reader applying a tail onto a SNAPSHOT's base. A snapshot's
   * base is `serialize(doc)` by construction -- derived plaintext, never a sealed envelope -- so
   * without this the sealed branch below demands an envelope and throws
   * `sealed record has a clear base.json`. The record is still sealed and its TRANSACTIONS are
   * still `tv:2`, so the unsealer is still built and still consulted per file; only the base skips
   * unsealing.
   *
   * The plaintext lives in the state root under the record's own regime, sealed at rest by
   * `snapshot-store.ts` and handed here already opened -- passing this does not put plaintext
   * anywhere new.
   *
   * PASSED FROM `read-record.ts` AND NOWHERE ELSE, like `precomputed` above. Found 2026-09-25 by
   * measurement, not review: every sealed test in the snapshot suite exercised a path where the
   * snapshot was DISCARDED, so the happy path was green and the feature was inert on all 36
   * signed records on this machine.
   */
  basePlaintext = false,
): Doc => {
  const classified = precomputed ?? classifyRecord(txns);

  if (classified.kind === "malformed-signed") {
    // Reported BEFORE the base is deserialized, and that order is load-bearing: a
    // malformed-signed record may still carry a SEALED base.json, which `deserialize` throws on.
    // The caller must hear about the withheld files even when the base is unreadable.
    reportMalformed(classified, onQuarantine);
    return deserialize(baseJson);
  }

  const sealedRegime = classified.kind === "signed" && classified.regime === "sealed";
  if (sealedRegime && seal === undefined) throw new Error(NEEDS_UNSEALER);

  // The base (spec §6): sealed at share time as `{ tv: 2, epoch, enc }`, the same shape as a
  // transaction's sealed half. `parseSealedBase` failing here is a DEFECT, not an absence — a
  // sealed record's base.json that isn't even shaped like a sealed base never got sealed in the
  // first place, which is not the same fact as "sealed, but not to this reader."
  const absences: SealedAbsence[] = [];
  let base: Doc;
  // `unsealOf`, filled in below, is what `replay` calls per `tv:2` file. It stays `undefined` for
  // a non-sealed record (never consulted); for a sealed one it is EITHER the real memoized
  // unsealer, OR — when the base itself came back unreadable — a synthetic `() => null` that
  // never touches `seal.unseal.unsealTxn` at all. See the `plaintext === null` branch below for
  // why (task-6 review, Important 3).
  let unsealOf: ((env: TxnEnvelopeV2, name: string, json: string) => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null) | undefined;
  if (sealedRegime && seal !== undefined && basePlaintext) {
    // A SNAPSHOT'S BASE: already plaintext. The transactions are untouched by this -- they are
    // still tv:2 and still go through the memoized unsealer below, exactly as they would have.
    base = deserialize(baseJson);
    unsealOf = txnUnsealerOf(seal.unseal);
  } else if (sealedRegime && seal !== undefined) {
    const sb = parseSealedBase(baseJson);
    if (sb === null) throw new Error("doc-dir: sealed record has a clear base.json");
    const plaintext = unsealBaseCached(seal.unseal.reader, BASE_FILE_NAME, baseJson, () => seal.unseal.unsealBase(baseJson));
    if (plaintext === null) {
      absences.push({ name: BASE_FILE_NAME, epoch: sb.epoch });
      base = emptyDocOf();
      // Without the true base, this reader has no trustworthy doc to apply ANY txn onto — a
      // splice's `deleteIds` name positions that only exist relative to the real base, so
      // attempting one over the empty stand-in risks a false `apply` throw that would read as
      // corruption rather than what it actually is: a member holding later epochs but not epoch
      // zero, who reads nothing until re-wrapped. The grant + heal shapes (spec §4.5) make that
      // transient — so every eligible txn is reported sealed-to-others UNDER ITS OWN EPOCH,
      // without even attempting to unseal it (never a quarantine either way, task-6 review
      // Important 3).
      unsealOf = () => null;
    } else {
      base = deserialize(plaintext);
      unsealOf = txnUnsealerOf(seal.unseal);
    }
  } else {
    base = deserialize(baseJson);
  }

  // Everything above answered ONE question — what document do we start from, and what does a
  // `tv:2` file mean once we have it. Everything after it is the replay, which no longer needs
  // to know how either answer was reached. `unsealOf` travels as a VALUE rather than being
  // re-derived from `seal`: it is a function of which branch above ran, not of the regime, and
  // the `plaintext === null` branch's synthetic `() => null` is exactly the case a re-derivation
  // would silently get wrong.
  //
  // The two collapse into ONE argument here, which is the only reason `seal` may be dropped when
  // `unsealOf` is absent: `unsealOf` is set by every branch that a sealed regime can reach, so
  // `unsealOf === undefined` means this record is not sealed, and on a record that is not sealed
  // `seal` is unreachable — `replay` produces no absence without an unsealer, so `onSealed` could
  // never have fired.
  const replaySeal: SealedReplay | undefined = seal === undefined || unsealOf === undefined
    ? undefined
    : { unseal: seal.unseal, onSealed: seal.onSealed, unsealOf, baseAbsences: absences };
  return loadOnto(base, txns, onQuarantine, onSkips, replaySeal, classified);
};

/**
 * EVERYTHING A SEALED REPLAY NEEDS, AS ONE VALUE — so the invalid combinations cannot be written.
 *
 * `unsealOf` is REQUIRED beside `unseal`, and that is the whole point of the type. They are not
 * independent: on a sealed record whose own base this reader cannot open, the base is an empty
 * stand-in AND every `tv:2` file must be reported sealed-to-others *without being attempted*
 * (`loadDoc`'s `plaintext === null` branch installs a synthetic `() => null` for exactly that).
 * Derive one from the other and that case silently gets the real unsealer instead.
 *
 * Before this was one parameter, `loadOnto(…, seal, cls, /* unsealOf *\/ undefined)` type-checked
 * on a sealed record and degraded to per-file quarantine inside `replay` rather than refusing
 * whole-write. House law: absence refuses, it never substitutes — so the fix is to make the
 * absence unconstructible, not to catch it at the call site.
 */
export interface SealedReplay {
  readonly unseal: Unsealer;
  readonly onSealed?: (absent: readonly SealedAbsence[]) => void;
  /** What `replay` calls per `tv:2` file. Required: see this interface's note. */
  readonly unsealOf: (env: TxnEnvelopeV2, name: string, json: string) => { readonly meta: TxnMeta; readonly ops: readonly Op[] } | null;
  /** Absences the BASE itself already carries, merged with `replay`'s so `onSealed` fires once. */
  readonly baseAbsences?: readonly SealedAbsence[];
}

/**
 * `loadDoc`, entered one step later: the caller already holds the base document.
 *
 * Same decomposition `buildSnapshot`/`snapshotFrom` uses. It exists because deserializing a base
 * is the expensive half — 186ms on a 2955-transaction record, measured 2026-09-25 — and a reader
 * holding a maintained reading has already paid it.
 *
 * It decides NOTHING about the base. The base is handed in, and so is everything the replay needs
 * to read a `tv:2` file — as one `SealedReplay`, whose own note explains why those cannot be two
 * arguments.
 */
export const loadOnto = (
  base: Doc,
  txns: readonly TxnFile[],
  onQuarantine: (bad: readonly QuarantinedTxn[]) => void = warnQuarantine,
  onSkips: (skips: readonly LoadSkip[]) => void = warnSkips,
  seal?: SealedReplay,
  /** See `loadDoc`'s note: a classification computed over the WHOLE log when `txns` is a tail. */
  precomputed?: RecordClass,
): Doc => {
  const classified = precomputed ?? classifyRecord(txns);

  if (classified.kind === "malformed-signed") {
    reportMalformed(classified, onQuarantine);
    return base;
  }
  // With `unsealOf` carried BY `seal`, this one check now covers what used to be two failure
  // shapes: a sealed record with no unsealer can no longer arrive as a `seal` that merely forgot
  // one, so `replay`'s own "reached replay without an unsealer" throw is unreachable from here.
  if (classified.kind === "signed" && classified.regime === "sealed" && seal === undefined) {
    throw new Error(NEEDS_UNSEALER);
  }
  const unsealOf = seal?.unsealOf;
  const baseAbsences = seal?.baseAbsences ?? [];

  const preQuarantined: QuarantinedTxn[] = (
    classified.kind === "signed" ? classified.quarantined : classified.skipped
  ).map((x) => ({ name: x.name, reason: x.reason }));
  const excluded = new Set(preQuarantined.map((x) => x.name));
  const eligible = txns.filter((t) => !excluded.has(t.name));
  // `parseAnyTxn` returns whichever signed dialect the file actually carries (tv:1 clear, tv:2
  // sealed) — `replay` is the layer that decides what each one means, via `unsealOf` below for
  // tv:2 and `clearEnvelopeOf` (unchanged) for tv:0/tv:1. Deferring the clear/sealed decision out
  // of `parse` and into `replay`'s per-file loop is what lets a sealed record's tv:2 files reach
  // the unsealer instead of being refused by `clearEnvelopeOf` at parse time.
  const parse: (json: string) => AnyEnvelope = classified.kind === "signed" ? parseAnyTxn : txnFromJson;

  const { doc, quarantined: postQuarantined, skips, sealed: postAbsences } = replay(base, eligible, parse, unsealOf);
  const quarantined = [...preQuarantined, ...postQuarantined];
  if (quarantined.length > 0) onQuarantine(quarantined);
  if (skips.length > 0) onSkips(skips);
  const allAbsences = [...baseAbsences, ...postAbsences];
  if (allAbsences.length > 0) seal?.onSealed?.(allAbsences);
  return doc;
};

// A document digest is the canonical serialized bytes (ADR 015). Two replicas that
// integrated the same txn set replay to the same Doc, hence the same digest — so digest
// equality IS the convergence check.
export const docDigest = (doc: Doc): string => serialize(doc);

// The next free counter for `agent`, derived from the AUTHORITATIVE ledger — the txn filenames'
// range tokens, NEVER a walk of the replayed doc. Each append-only file is named `<agent>.<range>.json`
// where `<range>` is `<from>-<to>` (or a lone `<n>`), and `to` is the counting allocator's own
// `from + used - 1` — so it covers EVERY counter the batch spent: runs, markOps, island seats,
// livenessIds on tombstones, and register-claim ids alike. A doc walk cannot reconstruct the last
// two (a livenessId lives in a liveness register, not a run/markOp/prop), which is exactly how a
// post-reload allocator undercounted and re-sold (julian,376)/(julian,458) in the flagship record.
// Returns `max(to over the agent's own files) + 1`, or 0 if the agent owns none (a fresh counter
// space starts at 0, per CLAUDE.md). Tolerates doubled range tokens (the two errata) by taking the
// max — it moves PAST them, never repairs them; foreign agents' names live in a disjoint space and
// are ignored. Accepts any iterable of filenames (e.g. the client's `seen` set).
const RANGE_TOKEN = /^(.+)\.(\d+)(?:-(\d+))?\.json$/;

// The pure filename-grammar parse -- `<agent>.<range>.json`, agent and range as MINTED, never as
// an envelope claims them. Factored out of `nextCounterFor` so a caller that needs the FILENAME's
// own claim (client-core.ts's `reserveCounters`, final-review I1: a file whose BODY fails to
// parse still has a filename, and the allocator law is the filenames' range tokens, never the
// applied/parsed subset) can reuse the identical parse rather than re-deriving it. Returns `null`
// for anything that does not match the grammar at all -- a name with no claimable range.
export const parseTxnFileName = (name: string): { readonly agent: string; readonly range: string } | null => {
  const m = RANGE_TOKEN.exec(name);
  if (!m) return null;
  return { agent: m[1]!, range: m[3] === undefined ? m[2]! : `${m[2]}-${m[3]}` };
};

export const nextCounterFor = (names: Iterable<string>, agent: AgentId): number => {
  let hi = -1;
  for (const name of names) {
    const parsed = parseTxnFileName(name);
    if (parsed === null || parsed.agent !== agent) continue; // not a well-formed name, or another agent's counter space
    const to = Number(parsed.range.split("-").pop());
    if (to > hi) hi = to;
  }
  return hi + 1;
};
