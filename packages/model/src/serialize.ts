import type { Doc } from "./doc.js";
import type { Run, IslandRun, TextRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import { pidCompare } from "./ids.js";
import { sumTree } from "./sumtree.js";
import { canonicalJson } from "./canonical-json.js";
import type { InsertRef, Op, Splice } from "./ops.js";
import type { Transaction, TxMeta } from "./transaction.js";

// Recursive canonical Doc persistence format: a Doc (incl. every island slot,
// recursively) serializes to ONE canonical JSON string via canonicalJson (sorted keys,
// deterministic — a lossy or ambiguous record is impossible by construction) and
// deserializes back to a real Doc (a fresh sumTree-backed store per level). Strict on the
// envelope (version, run-kind vocabulary, per-kind identity fields) but faithful on
// everything else: unknown island types and emergent tree malformation (orphaned parents,
// invalid nesting, tombstones) round-trip verbatim — this is a storage format, not a
// correction pass. Corrections belong to projection.

const FORMAT_VERSION = 3;
const KNOWN_KINDS = new Set(["text", "marker", "island", "inline-object"]);

interface DocBody {
  readonly runs: readonly unknown[];
  readonly markOps: readonly MarkOp[];
}

/**
 * ONE DOCUMENT, ONE SERIALIZATION (row 173).
 *
 * Adjacent text runs that describe a contiguous span of one seat's characters, agreeing on
 * everything else, are the same span however the store came to hold them in pieces. Left
 * unmerged, `serialize` is PATH-dependent: replaying a record whole and replaying a prefix then
 * applying the rest produce identical documents in different bytes (measured on a real record: 61,552
 * characters identical by id, liveness and order; 10,783 runs versus 10,951).
 *
 * That matters because two things compare these bytes — a host's reading
 * token, whose refusal tells a person to "read again", and a host's receipt digest, the replica
 * identity peers are told to quote. A check whose remedy is "read
 * again" must never be able to fail on a correct read.
 *
 * Merged only when: both are text, the same peer, the second starts exactly where the first ends,
 * and EVERYTHING else about the run is equal. "Everything else" is compared by canonicalizing the
 * run with `startId` and `text` removed, rather than by listing fields — so a field added to
 * `TextRun` later is included automatically instead of being silently ignored here.
 *
 * `deserialize` is untouched: this changes how a document is written down, never what it means.
 */
const restOf = (r: Run): string => {
  const { startId: _s, text: _t, ...rest } = r as TextRun;
  return canonicalJson(rest);
};
const mergeable = (a: Run, b: Run): boolean =>
  a.kind === "text" && b.kind === "text"
  && a.startId.peer === b.startId.peer
  && a.startId.counter + a.text.length === b.startId.counter
  && restOf(a) === restOf(b);

const coalesce = (runs: readonly Run[]): Run[] => {
  const out: Run[] = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    if (prev !== undefined && mergeable(prev, r)) {
      out[out.length - 1] = { ...(prev as TextRun), text: (prev as TextRun).text + (r as TextRun).text };
      continue;
    }
    out.push(r);
  }
  return out;
};

const docBody = (d: Doc): DocBody => ({
  runs: coalesce([...d.store.runs()]).map(runToSer),
  markOps: [...d.markOps].sort((a, b) => pidCompare(a.id, b.id)), // canonical log order
});

const runToSer = (r: Run): unknown => {
  if (r.kind !== "island") return r; // text/marker/inline-object are already plain
  const slots = Object.fromEntries(Object.entries(r.slots).map(([slotId, slotDoc]) => [slotId, docBody(slotDoc)]));
  return { ...r, slots }; // canonicalJson sorts the slot keys + prop keys
};

export const serialize = (d: Doc): string => {
  const body = docBody(d);
  return canonicalJson({ v: FORMAT_VERSION, ...body });
};

export const deserialize = (str: string): Doc => {
  const o = JSON.parse(str) as { v?: unknown } & Partial<DocBody>;
  if (o.v !== FORMAT_VERSION)
    throw new Error(`@zettel/model: unsupported doc format version ${String(o.v)} (expected ${FORMAT_VERSION})`);
  return bodyToDoc(o);
};

const bodyToDoc = (b: Partial<DocBody>): Doc => {
  // Body-container shape check — keeps a corrupt body's diagnostic consistent with the
  // namespaced envelope errors above (a stray TypeError from `.map`/spread otherwise). Still
  // scoped to the envelope: this validates the CONTAINERS are arrays/objects, not the run/op
  // contents (those stay faithful — serToRun only rejects a missing identity field).
  if (b.runs !== undefined && !Array.isArray(b.runs))
    throw new Error(`@zettel/model: malformed doc body — "runs" must be an array`);
  if (b.markOps !== undefined && !Array.isArray(b.markOps))
    throw new Error(`@zettel/model: malformed doc body — "markOps" must be an array`);
  return {
    store: sumTree((b.runs ?? []).map(serToRun)),
    markOps: (b.markOps ?? []) as Doc["markOps"],
  };
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// ---- transactions --------------------------------------------------------------------------
//
// A transaction as one canonical JSON string, for sending to another editor. The only place an op
// holds a `Doc` is an island run's slots, and the only place an op holds runs is a splice's
// inserted content (a mark change holds a plain mark op); those runs are written as `serialize`
// writes a document's runs, slots recursively. An optional field left `undefined` is written as
// absent, which is what it means.

const TXN_FORMAT_VERSION = 1;

const withoutUndefined = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(withoutUndefined);
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (x === undefined ? [] : [[k, withoutUndefined(x)]])));
};

const opToSer = (op: Op): unknown =>
  op.op === "splice" && op.insert !== undefined ? { ...op, insert: { ...op.insert, content: op.insert.content.map(runToSer) } } : op;

/** `txn` as one canonical JSON string, with a format version; `decodeTransaction` reads it back. */
export const encodeTransaction = (txn: Transaction): string =>
  canonicalJson(withoutUndefined({ v: TXN_FORMAT_VERSION, ops: txn.ops.map(opToSer), meta: txn.meta }));

/** The transaction `encodeTransaction` wrote. Throws for another format version, for an op that is
 *  not a plain object with a string `op`, and for an inserted run that is not a plain object or
 *  names no kind it knows. An op of a kind it does not know is kept, for `apply` to skip. */
export const decodeTransaction = (str: string): Transaction => {
  const o = JSON.parse(str) as { v?: unknown; ops?: unknown; meta?: unknown };
  if (o.v !== TXN_FORMAT_VERSION)
    throw new Error(`@zettel/model: unsupported transaction format version ${String(o.v)} (expected ${TXN_FORMAT_VERSION})`);
  if (!Array.isArray(o.ops) || !isPlainObject(o.meta))
    throw new Error(`@zettel/model: malformed transaction — "ops" must be an array and "meta" an object`);
  const ops = o.ops.map((op): Op => {
    // An op of a kind this version does not know passes through as it is: `apply` skips it as
    // `unknown-op` and applies the rest, and the codec is no stricter than `apply`.
    if (!isPlainObject(op) || typeof op["op"] !== "string")
      throw new Error(`@zettel/model: an op must be an object with a string "op": ${JSON.stringify(op)}`);
    const insert = op["insert"];
    if (op["op"] !== "splice" || !isPlainObject(insert)) return op as unknown as Op;
    if (!Array.isArray(insert["content"])) throw new Error(`@zettel/model: malformed splice — "insert.content" must be an array`);
    return { ...(op as unknown as Splice), insert: { after: insert["after"] as InsertRef, content: insert["content"].map(serToRun) } };
  });
  return { ops, meta: o.meta as unknown as TxMeta };
};

// Reject a run missing its kind's required IDENTITY field(s) (`text`: `startId` + `text`;
// `marker`/`island`/`inline-object`: `id`) — a structurally malformed run. Deliberately does
// NOT validate anything beyond identity-field presence: emergent tree properties (parents,
// nesting, an unknown island `type`) are faithful data, not the serializer's business.
const requireField = (r: Record<string, unknown>, field: string, kind: string): void => {
  if (r[field] === undefined)
    throw new Error(`@zettel/model: run of kind ${JSON.stringify(kind)} is missing required field ${JSON.stringify(field)}`);
};

const serToRun = (r: unknown): Run => {
  if (!isPlainObject(r)) throw new Error(`@zettel/model: run must be a plain object, got ${JSON.stringify(r)}`);
  const kind = r["kind"];
  if (typeof kind !== "string" || !KNOWN_KINDS.has(kind))
    throw new Error(`@zettel/model: unknown run kind ${JSON.stringify(kind)}`);
  if (kind === "text") {
    requireField(r, "startId", kind);
    requireField(r, "text", kind);
  } else {
    requireField(r, "id", kind); // marker / island / inline-object
  }
  if (kind === "island") {
    const isl = r as unknown as IslandRun & { slots: Record<string, Partial<DocBody>> };
    const slots = Object.fromEntries(Object.entries(isl.slots ?? {}).map(([slotId, body]) => [slotId, bodyToDoc(body)]));
    return { ...(r as unknown as IslandRun), slots };
  }
  return r as unknown as Run; // faithful: emergent malformation preserved (parents, nesting, tombstones)
};
