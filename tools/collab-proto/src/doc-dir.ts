import { deserialize, serialize, apply, getIslandModel, type Doc, type AgentId } from "@zettel/model";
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

// The highest counter agent `agent` has used ANYWHERE in the doc (top-level runs, markOps,
// every island slot recursively, and island PROPS ids via each type's registered `idsInProps`
// facet — e.g. a reaction/resolve op id that lives only in props). Correctness of the props
// scan depends on the island facet being registered: an unregistered type silently skips its
// props ids (every real caller registers first). -1 if none. A fresh session allocates from
// `highestCounter + 1` so it never collides with the loaded doc's existing ids.
export const highestCounter = (doc: Doc, agent: AgentId): number => {
  let hi = -1;
  const bump = (c: number) => { if (c > hi) hi = c; };
  const walk = (d: Doc): void => {
    for (const r of d.store.runs()) {
      if (r.kind === "text") { if (r.startId.agent === agent) bump(r.startId.counter + r.text.length - 1); }
      else if (r.id.agent === agent) bump(r.id.counter);
      if (r.kind === "island") {
        const facet = getIslandModel(r.islandType);
        if (facet?.idsInProps) for (const id of facet.idsInProps(r.props)) { if (id.agent === agent) bump(id.counter); }
        for (const slot of Object.values(r.slots)) walk(slot);
      }
    }
    for (const op of d.markOps) if (op.id.agent === agent) bump(op.id.counter);
  };
  walk(doc);
  return hi;
};
