import { canonicalJson, serialize, deserialize } from "@zettel/model";
import type { AgentId, Doc, Run, IslandRun, Op, Splice, InsertRef, Transaction, TxMeta } from "@zettel/model";

// Provisional transaction serialization for the sneakernet prototype.
//
//   *** tv: 0 — THIS IS NOT A FROZEN FORMAT. ***
//
// The model froze the *document* format (ADR 015); the *transaction* format is still
// the operator's to design. This module is a working draft the operator's official
// txn-format slice supersedes. `tv: 0` marks it provisional; a real format starts at a
// declared version with its own ADR. Do not build anything durable on these bytes.
//
// Ground truth reused from the model: a Transaction is `{ ops, meta }` (transaction.ts),
// ops are `splice | mark | island | island-file` (ops.ts). Everything in an op is already
// JSON-plain EXCEPT the `Doc` slot values of an island run — carried either inside a splice's
// `insert.content` (a placed filing) or directly on `island-file` (an unplaced filing, spec
// unplaced-islands §1.2) — those are converted to/from ADR-015 bodies via the model's own
// `serialize`/`deserialize`, so this never re-implements (and never drifts from) the frozen doc
// canonicalization.

const FORMAT_TV = 0;

// Claimed wall-time (epoch ms) is a writer's claim recorded in meta, NEVER consulted by
// merge/rebase logic — provenance for "2h ago" only. Rides the envelope's meta.
export interface TxnMeta extends TxMeta {
  readonly time?: number;
  /** Optional one-line claimed intent. Ops remain the evidence. */
  readonly message?: string;
  // Which surface/verb minted this write. Stays OPTIONAL on the type: a record read from disk
  // may predate this field entirely ("no door" is the honest pre-instrument reading, Task 5),
  // and an older binary must not choke on it (Task 7's meta-tolerance). What is no longer
  // optional is the WRITE side -- see `envelopeOf`'s required `door` parameter below, which is
  // the only place this repo may mint a fresh envelope. A field that is structurally impossible
  // to omit at birth, and only tolerantly optional on read, is the whole point of Task 6b.
  readonly door?: string;
  /** The writing seat's picture claim (ADR 030, avatar.ts): a png/svg data uri, or "" for none.
   *  Optional forever -- only the transaction that sets or changes a picture carries it. */
  readonly avatar?: string;
}

export interface TxnEnvelope {
  readonly tv: typeof FORMAT_TV;
  readonly agent: AgentId; // the batch owner (matches the butler filename's <agent>)
  readonly range: string; // the counter-range this batch consumed (matches <counter-range>)
  // A Lamport-style logical clock stamped by the writer: strictly greater than every seq the
  // writer had integrated when it produced this batch. Sorting integration by (seq, agent,
  // from-counter) is a deterministic total order that RESPECTS causality (a reply always
  // outranks the comment that created its thread) — the delivery-order reconciliation the
  // §3 convergence property needs. NOT a wall clock (see meta.time).
  readonly seq: number;
  readonly meta: TxnMeta;
  readonly ops: readonly Op[];
}

// ---- Doc <-> body, reusing the model's frozen serializer (drift-free) --------

const mapVals = <T, U>(rec: Readonly<Record<string, T>>, f: (v: T) => U): Record<string, U> =>
  Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, f(v)]));

// A Doc's canonical body is `serialize(doc)` minus the top-level `v` envelope key.
const docToBody = (d: Doc): unknown => {
  const o = JSON.parse(serialize(d)) as Record<string, unknown>;
  delete o["v"];
  return o;
};
// Version-by-key-presence, mirroring serialize.ts's own emission rule (spec §6): a body with an
// `unplaced` key round-trips at v2, everything else stays v1 — never a fixed constant here
// either, so this can never drift from what `docToBody` actually produced.
const bodyToDoc = (b: unknown): Doc =>
  deserialize(JSON.stringify({ v: (b as { unplaced?: unknown }).unplaced !== undefined ? 2 : 1, ...(b as object) }));

const runToPlain = (r: Run): unknown =>
  r.kind === "island" ? { ...r, slots: mapVals(r.slots, docToBody) } : r;

const plainToRun = (r: unknown): Run => {
  const rr = r as Record<string, unknown>;
  if (rr["kind"] === "island")
    return { ...(rr as unknown as IslandRun), slots: mapVals(rr["slots"] as Record<string, unknown>, bodyToDoc) };
  return r as Run;
};

// A splice's inserted island runs carry Docs, and so does `island-file`'s own `island` (spec
// unplaced-islands §1.2 — the filing op mints an IslandRun with no position, but its `body`
// slot is still a live in-memory Doc). Mark/island(-change) ops are already JSON-plain.
//
// This is the SAME `island` Doc-slot problem `runToPlain` already solves for a placed island
// sitting inside a splice's `insert.content` — `island-file` just carries the run directly
// rather than nested in a splice, so it reuses `runToPlain` rather than re-deriving the walk.
// Provisional (tv:0, see the module comment): this is txn-io's own plain-JSON encoding, not the
// model's frozen wire format — full `doc.unplaced` wire support at the SERIALIZE layer (v2 +
// round-trip, spec §6/§10 G7) is a separate, later task.
export const opToPlain = (op: Op): unknown =>
  op.op === "splice" && op.insert
    ? { ...op, insert: { ...op.insert, content: op.insert.content.map(runToPlain) } }
    : op.op === "island-file"
    ? { ...op, island: runToPlain(op.island) }
    : op;

export const plainToOp = (o: unknown): Op => {
  const op = o as Record<string, unknown>;
  if (op["op"] === "splice" && op["insert"] !== undefined) {
    const ins = op["insert"] as { after: InsertRef; content: readonly unknown[] };
    return { ...(op as unknown as Splice), insert: { after: ins.after, content: ins.content.map(plainToRun) } };
  }
  if (op["op"] === "island-file") {
    return { ...op, island: plainToRun(op["island"]) as IslandRun } as unknown as Op;
  }
  return o as Op;
};

// ---- public API -------------------------------------------------------------

// Build the envelope input from a Transaction + the counter range it consumed + the writer's
// Lamport seq, optionally stamping a claimed wall-time (epoch ms) into meta.
//
// `door` is REQUIRED and third-positional (Task 6b, "an unstamped write becomes
// unconstructible"): every write path that reaches this function must name which surface/verb
// minted it, at the call site, as real code rather than a convention someone could forget. This
// is the ONE choke point every txn envelope is built through -- `txnToJson` only serializes an
// envelope that already exists, so requiring `door` HERE closes every write path at once,
// including ones nobody has written yet. No default, no `?? "unknown"`: a caller that genuinely
// cannot name a door is a finding, not a hole to plug.
export const envelopeOf = (
  txn: Transaction, range: string, door: string, opts?: { seq?: number; time?: number },
): Omit<TxnEnvelope, "tv"> => ({
  agent: txn.meta.agent,
  range,
  seq: opts?.seq ?? 0,
  meta: opts?.time === undefined ? { ...txn.meta, door } : { ...txn.meta, door, time: opts.time },
  ops: txn.ops,
});

// The Transaction the model's apply/rebase consume. Takes only the fields it reads, so both
// envelope dialects (tv:0, and identity.ts's signed tv:1) can pass through one door.
export const txnOf = (env: Pick<TxnEnvelope, "ops" | "meta">): Transaction => ({ ops: env.ops, meta: env.meta });

// Format a counter range token (matches the butler filename's <counter-range>).
export const rangeToken = (from: number, to: number): string => (from === to ? `${from}` : `${from}-${to}`);

// The FIRST / LAST counter a range token declares consumed — the two ends of `<from>-<to>` (or the
// lone counter of a single-token `<n>`). A batch's range is the authoritative ledger of every
// counter it spent (the counting allocator stamps `to = from + used - 1`, covering runs, markOps,
// island seats, livenessIds and register claims alike), so `rangeStart`/`rangeEnd` are what an
// allocator derives its next free counter from — never a walk of the replayed doc.
export const rangeStart = (range: string): number => Number(range.split("-")[0]);
export const rangeEnd = (range: string): number => { const p = range.split("-"); return Number(p[p.length - 1]); };

/** One write, as a range of counters its seat spent: the shape a diff reading is scoped by. */
export interface WriteRangeName {
  readonly agent: string;
  readonly from: number;
  readonly to: number;
}

/**
 * Read a transaction FILENAME as the write it names — `julian.695-705.json`, with or without the
 * suffix. `null` when the name is not a write's.
 *
 * More than one surface needs this: `read --changes`, the MCP door beside it, and the browser's
 * change walk, which turns the files it has not read into the change set it asks the reading for.
 * They must agree, or "what did these writes do" means something different in each.
 *
 * The seat/range split is the LAST dot: a seat is namespaced (`cc/perf`), and only the range token
 * is guaranteed dot-free. A backwards range is NOT a write — `rangeEnd` would answer for it, and a
 * membership test built on the answer would contain nothing at all, silently.
 */
export const writeRangeOfName = (name: string): WriteRangeName | null => {
  const bare = name.endsWith(".json") ? name.slice(0, -".json".length) : name;
  const dot = bare.lastIndexOf(".");
  if (dot <= 0 || dot === bare.length - 1) return null;
  const agent = bare.slice(0, dot), range = bare.slice(dot + 1);
  if (!/^\d+(-\d+)?$/.test(range)) return null;
  const from = rangeStart(range), to = rangeEnd(range);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from) return null;
  return { agent, from, to };
};

export const txnToJson = (env: Omit<TxnEnvelope, "tv">): string =>
  canonicalJson({ tv: FORMAT_TV, agent: env.agent, range: env.range, seq: env.seq, meta: env.meta, ops: env.ops.map(opToPlain) });

export const txnFromJson = (json: string): TxnEnvelope => {
  const o = JSON.parse(json) as Record<string, unknown>;
  if (o["tv"] !== FORMAT_TV)
    throw new Error(`txn-io: unsupported txn format tv ${String(o["tv"])} (expected ${FORMAT_TV}, provisional)`);
  if (typeof o["agent"] !== "string") throw new Error("txn-io: envelope missing string `agent`");
  if (typeof o["range"] !== "string") throw new Error("txn-io: envelope missing string `range`");
  if (typeof o["seq"] !== "number") throw new Error("txn-io: envelope missing number `seq`");
  if (o["meta"] === null || typeof o["meta"] !== "object") throw new Error("txn-io: envelope missing object `meta`");
  if (!Array.isArray(o["ops"])) throw new Error("txn-io: envelope `ops` must be an array");
  return {
    tv: FORMAT_TV,
    agent: o["agent"],
    range: o["range"],
    seq: o["seq"],
    meta: o["meta"] as TxnMeta,
    ops: (o["ops"] as readonly unknown[]).map(plainToOp),
  };
};
