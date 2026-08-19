import type { Doc } from "./doc.js";
import type { Run, IslandRun } from "./runs.js";
import type { MarkOp } from "./marks.js";
import { pidCompare } from "./ids.js";
import { sumTree } from "./sumtree.js";
import { canonicalJson } from "./canonical-json.js";

// Recursive canonical Doc persistence format (ADR 015): a Doc (incl. every island slot,
// recursively) serializes to ONE canonical JSON string via canonicalJson (sorted keys,
// deterministic — a lossy or ambiguous record is impossible by construction) and
// deserializes back to a real Doc (a fresh sumTree-backed store per level). Strict on the
// envelope (version, run-kind vocabulary, per-kind identity fields) but faithful on
// everything else: unknown island types and emergent tree malformation (orphaned parents,
// invalid nesting, tombstones) round-trip verbatim — this is a storage format, not a
// correction pass. Corrections belong to projection (see docs/decisions, M2 repair work).

// Emission is version-by-content (spec §6), not a fixed constant: v1 when a doc's `unplaced`
// map is empty (byte-identical to every pre-Task-8 record — no digest anywhere moves), v2 with
// the `unplaced` key otherwise. v2-with-empty-map is never emitted (canonical: one doc state,
// one byte form). `deserialize` accepts both 1 and 2 forever; v2 without the key and v1 both
// read back to an empty map.
const FORMAT_VERSION = 2;
const KNOWN_KINDS = new Set(["text", "marker", "island", "inline-object"]);

interface DocBody {
  readonly runs: readonly unknown[];
  readonly markOps: readonly MarkOp[];
  readonly unplaced?: Record<string, unknown>;
}

const docBody = (d: Doc): DocBody => {
  const base = {
    runs: [...d.store.runs()].map(runToSer),
    markOps: [...d.markOps].sort((a, b) => pidCompare(a.id, b.id)), // canonical log order
  };
  if (d.unplaced.size === 0) return base; // no key at all — this IS the v1-emission proof
  const unplaced: Record<string, unknown> = {};
  for (const [k, isl] of d.unplaced) unplaced[k] = runToSer(isl); // canonicalJson sorts the keys
  return { ...base, unplaced };
};

const runToSer = (r: Run): unknown => {
  if (r.kind !== "island") return r; // text/marker/inline-object are already plain
  const slots: Record<string, DocBody> = {};
  for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = docBody(slotDoc);
  return { ...r, slots }; // canonicalJson sorts the slot keys + prop keys
};

export const serialize = (d: Doc): string => {
  const body = docBody(d);
  return canonicalJson({ v: body.unplaced === undefined ? 1 : FORMAT_VERSION, ...body });
};

export const deserialize = (str: string): Doc => {
  const o = JSON.parse(str) as { v?: unknown } & Partial<DocBody>;
  if (o.v !== 1 && o.v !== 2)
    throw new Error(`@zettel/model: unsupported doc format version ${String(o.v)} (expected 1 or 2)`);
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
  if (b.unplaced !== undefined && !isPlainObject(b.unplaced))
    throw new Error(`@zettel/model: malformed doc body — "unplaced" must be an object`);
  return {
    store: sumTree((b.runs ?? []).map(serToRun)),
    markOps: (b.markOps ?? []) as Doc["markOps"],
    unplaced: new Map(Object.entries(b.unplaced ?? {}).map(([k, r]) => [k, serToRun(r) as IslandRun])),
  };
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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
    const slots: Record<string, Doc> = {};
    for (const [slotId, body] of Object.entries(isl.slots ?? {})) slots[slotId] = bodyToDoc(body);
    return { ...(r as unknown as IslandRun), slots };
  }
  return r as unknown as Run; // faithful: emergent malformation preserved (parents, nesting, tombstones)
};
