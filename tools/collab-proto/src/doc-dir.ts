import { deserialize, serialize, apply, type Doc, type AgentId } from "@zettel/model";
import { txnFromJson, txnOf, type TxnEnvelope } from "./txn-io.ts";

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
  readonly env: TxnEnvelope;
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

export const loadDoc = (baseJson: string, txns: readonly TxnFile[]): Doc => {
  const base = deserialize(baseJson);
  const loaded: Loaded[] = txns.map((t) => ({ env: txnFromJson(t.json), name: t.name }));
  loaded.sort(orderKey);
  return loaded.reduce((doc, l) => apply(doc, txnOf(l.env)), base);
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
export const nextCounterFor = (names: Iterable<string>, agent: AgentId): number => {
  let hi = -1;
  for (const name of names) {
    const m = RANGE_TOKEN.exec(name);
    if (!m || m[1] !== agent) continue; // not a well-formed name, or another agent's counter space
    const to = m[3] === undefined ? Number(m[2]) : Number(m[3]);
    if (to > hi) hi = to;
  }
  return hi + 1;
};
