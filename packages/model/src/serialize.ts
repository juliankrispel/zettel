import type { Doc } from "./doc.js";
import type { Run, IslandRun, TextRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import { pidCompare, serializePositionId, type PositionId } from "./ids.js";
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

/** The document as JSON text, deleted positions and every mark change included, for a host to
 *  store; `deserialize` reads it back. The same document always gives the same text. */
export const serialize = (d: Doc): string => {
  const body = docBody(d);
  return canonicalJson({ v: FORMAT_VERSION, ...body });
};

/** The document `serialize` wrote as `str`. Throws for text that is not JSON or of another format
 *  version, when its runs or mark changes are not lists, and for a run of an unknown kind or
 *  without its id (or a text run's text). */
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

// A transaction comes from another machine, and `apply` (inside `applyExternal`, which does not
// contain a throw), `invert`, the reading index and the allocator read its fields without checking
// them. So for the two kinds this version knows, every field those read is checked here, at the
// shape level, and a bad one is refused before anything applies. Fields nothing reads, and ops of
// a kind this version does not know, pass through as they are.
const malformed = (where: string, v: unknown): never => {
  throw new Error(`@zettel/model: malformed transaction — ${where}: ${String(JSON.stringify(v)).slice(0, 200)}`);
};
const fields = (v: unknown, where: string): Record<string, unknown> => (isPlainObject(v) ? v : malformed(where, v));
const string = (v: unknown, where: string): void => { if (typeof v !== "string") malformed(where, v); };
const optional = (v: unknown, where: string, check: (v: unknown, where: string) => void): void => { if (v !== undefined) check(v, where); };
const array = (v: unknown, where: string, each: (v: unknown, where: string) => void): void => {
  if (!Array.isArray(v)) malformed(where, v);
  (v as unknown[]).forEach((x, i) => each(x, `${where}[${i}]`));
};
// An id is what `serializePositionId` accepts: a non-empty well-formed peer and a non-negative
// safe-integer counter. A stamp may also carry a numeric clock.
const positionId = (v: unknown, where: string): void => {
  const o = fields(v, where);
  string(o["peer"], `${where}.peer`);
  try { serializePositionId(o as unknown as PositionId); } catch { malformed(where, v); }
  optional(o["clock"], `${where}.clock`, (c, w) => { if (typeof c !== "number") malformed(w, c); });
};
const anchor = (v: unknown, where: string): void => {
  const o = fields(v, where);
  if (o["ref"] !== "doc-start" && o["ref"] !== "doc-end") positionId(o["ref"], `${where}.ref`);
  if (o["bias"] !== "before" && o["bias"] !== "after") malformed(`${where}.bias`, o["bias"]);
};
const markOp = (v: unknown, where: string): void => {
  const o = fields(v, where);
  positionId(o["id"], `${where}.id`);
  string(o["type"], `${where}.type`);
  if (o["action"] !== "add" && o["action"] !== "remove") malformed(`${where}.action`, o["action"]);
  anchor(o["start"], `${where}.start`);
  anchor(o["end"], `${where}.end`);
  optional(o["target"], `${where}.target`, positionId);
};
const object = (v: unknown, where: string): void => { fields(v, where); };
const flag = (v: unknown, where: string): void => { if (typeof v !== "boolean") malformed(where, v); };
const run = (v: unknown, where: string): void => {
  const o = fields(v, where);
  optional(o["deleted"], `${where}.deleted`, flag);
  optional(o["livenessId"], `${where}.livenessId`, positionId);
  switch (o["kind"]) {
    case "text":
      positionId(o["startId"], `${where}.startId`); string(o["text"], `${where}.text`); object(o["attrs"], `${where}.attrs`);
      return;
    case "marker":
      positionId(o["id"], `${where}.id`); string(o["markerType"], `${where}.markerType`); object(o["attrs"], `${where}.attrs`);
      optional(o["parent"], `${where}.parent`, positionId);
      return;
    case "inline-object":
      positionId(o["id"], `${where}.id`); string(o["objectType"], `${where}.objectType`); object(o["props"], `${where}.props`);
      return;
    case "island":
      positionId(o["id"], `${where}.id`); string(o["islandType"], `${where}.islandType`); object(o["props"], `${where}.props`);
      for (const [slot, body] of Object.entries(fields(o["slots"], `${where}.slots`))) {
        const b = fields(body, `${where}.slots.${slot}`);
        array(b["runs"], `${where}.slots.${slot}.runs`, run);
        array(b["markOps"], `${where}.slots.${slot}.markOps`, markOp);
      }
      return;
    default:
      malformed(`${where}.kind`, o["kind"]);
  }
};
const path = (v: unknown, where: string): void => array(v, where, (step, w) => {
  const o = fields(step, w);
  positionId(o["islandId"], `${w}.islandId`);
  string(o["slotId"], `${w}.slotId`);
});
const knownOp = (o: Record<string, unknown>, where: string): void => {
  optional(o["path"], `${where}.path`, path);
  if (o["op"] === "mark") { markOp(o["markOp"], `${where}.markOp`); return; }
  array(o["deleteIds"], `${where}.deleteIds`, positionId);
  optional(o["reviveIds"], `${where}.reviveIds`, (r, w) => array(r, w, positionId));
  optional(o["livenessId"], `${where}.livenessId`, positionId);
  if (o["livenessId"] === undefined && ((o["deleteIds"] as unknown[]).length > 0 || ((o["reviveIds"] as unknown[] | undefined)?.length ?? 0) > 0))
    malformed(`${where}.livenessId`, undefined); // a delete or revive needs one
  optional(o["insert"], `${where}.insert`, (ins, w) => {
    const i = fields(ins, w);
    if (i["after"] !== "doc-start") positionId(i["after"], `${w}.after`);
    array(i["content"], `${w}.content`, run);
  });
};
const meta = (v: unknown): void => {
  const o = fields(v, "meta");
  string(o["origin"], "meta.origin");
  string(o["peer"], "meta.peer");
  if (o["peer"] === "") malformed("meta.peer", "");
  optional(o["undoGroup"], "meta.undoGroup", string);
  optional(o["clock"], "meta.clock", (c, w) => { if (typeof c !== "number") malformed(w, c); });
};

/** The transaction `encodeTransaction` wrote. Throws for another format version, for an op that is
 *  not a plain object with a string `op`, and for a splice, mark change or meta with a field that
 *  `apply`, `invert` or the reading index reads missing or of the wrong shape. An op of a kind it
 *  does not know is kept, for `apply` to skip. */
export const decodeTransaction = (str: string): Transaction => {
  const o = JSON.parse(str) as { v?: unknown; ops?: unknown; meta?: unknown };
  if (o.v !== TXN_FORMAT_VERSION)
    throw new Error(`@zettel/model: unsupported transaction format version ${String(o.v)} (expected ${TXN_FORMAT_VERSION})`);
  if (!Array.isArray(o.ops) || !isPlainObject(o.meta))
    throw new Error(`@zettel/model: malformed transaction — "ops" must be an array and "meta" an object`);
  meta(o.meta);
  const ops = o.ops.map((op, i): Op => {
    // An op of a kind this version does not know passes through as it is: `apply` skips it as
    // `unknown-op` and applies the rest, and the codec is no stricter than `apply`.
    if (!isPlainObject(op) || typeof op["op"] !== "string")
      throw new Error(`@zettel/model: an op must be an object with a string "op": ${JSON.stringify(op)}`);
    if (op["op"] !== "splice" && op["op"] !== "mark") return op as unknown as Op;
    knownOp(op, `ops[${i}]`);
    const insert = op["insert"];
    if (op["op"] !== "splice" || !isPlainObject(insert)) return op as unknown as Op;
    return { ...(op as unknown as Splice), insert: { after: insert["after"] as InsertRef, content: (insert["content"] as unknown[]).map(serToRun) } };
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
