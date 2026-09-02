import { deserialize, serialize, apply, type Doc, type AgentId, type Skip } from "@zettel/model";
import { txnFromJson, type TxnEnvelope } from "./txn-io.ts";
import { classifyRecord, clearEnvelopeOf, parseAnyTxn, type TxnEnvelopeV1 } from "./identity.ts";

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
  readonly env: TxnEnvelope | TxnEnvelopeV1;
  readonly name: string;
}

// The canonical replay order: Lamport `seq` first (so a reply always replays AFTER the
// comment that created its thread — causal consistency), then agent, then the batch's first
// counter (numeric — filename STRING order would misorder "10-" before "5-"). A pure
// function of the txn set, so every replica converges regardless of arrival order.
const fromCounter = (range: string): number => Number(range.split("-")[0]);
const orderKey = (a: Loaded, b: Loaded): number =>
  a.env.seq !== b.env.seq ? a.env.seq - b.env.seq
    : a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1
      : fromCounter(a.env.range) - fromCounter(b.env.range);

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
const replay = (
  base: Doc,
  files: readonly TxnFile[],
  parse: (json: string) => TxnEnvelope | TxnEnvelopeV1,
): { readonly doc: Doc; readonly quarantined: readonly QuarantinedTxn[]; readonly skips: readonly LoadSkip[] } => {
  const quarantined: QuarantinedTxn[] = [];
  const loaded: Loaded[] = [];
  for (const t of files) {
    try { loaded.push({ env: parse(t.json), name: t.name }); }
    catch (e) { quarantined.push({ name: t.name, reason: reasonOf(e) }); }
  }
  loaded.sort(orderKey);
  const skips: LoadSkip[] = [];
  let doc = base;
  for (const l of loaded) {
    const fileSkips: LoadSkip[] = [];
    try {
      doc = apply(doc, { ops: l.env.ops, meta: l.env.meta }, (s) => fileSkips.push({ ...s, file: l.name }));
      skips.push(...fileSkips);
    } catch (e) {
      quarantined.push({ name: l.name, reason: reasonOf(e) });
    }
  }
  return { doc, quarantined, skips };
};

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
export const loadDoc = (
  baseJson: string,
  txns: readonly TxnFile[],
  onQuarantine: (bad: readonly QuarantinedTxn[]) => void = warnQuarantine,
  onSkips: (skips: readonly LoadSkip[]) => void = warnSkips,
): Doc => {
  const base = deserialize(baseJson);
  const classified = classifyRecord(txns);

  if (classified.kind === "malformed-signed") {
    const bad = classified.withheld.map((name) => ({ name, reason: classified.reason }));
    if (bad.length > 0) onQuarantine(bad);
    return base;
  }

  const preQuarantined: QuarantinedTxn[] = (
    classified.kind === "signed" ? classified.quarantined : classified.skipped
  ).map((x) => ({ name: x.name, reason: x.reason }));
  const excluded = new Set(preQuarantined.map((x) => x.name));
  const eligible = txns.filter((t) => !excluded.has(t.name));
  // A sealed record's files reach `replay` as ciphertext: `clearEnvelopeOf` refuses each one by
  // name, and `replay`'s per-file catch turns that into an ordinary quarantine receipt rather
  // than a thrown load. Unsealing is the host's job, not this loader's.
  const parse: (json: string) => TxnEnvelope | TxnEnvelopeV1 =
    classified.kind === "signed" ? (json) => clearEnvelopeOf(parseAnyTxn(json)) : txnFromJson;

  const { doc, quarantined: postQuarantined, skips } = replay(base, eligible, parse);
  const quarantined = [...preQuarantined, ...postQuarantined];
  if (quarantined.length > 0) onQuarantine(quarantined);
  if (skips.length > 0) onSkips(skips);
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
