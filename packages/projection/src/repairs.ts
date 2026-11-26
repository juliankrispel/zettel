import { defaultSchema, indent, tx, pid, offsetOf, type Doc, type IslandRun, type Op, type Path, type PositionId, type Schema, type Transaction } from "@zettel/model";
import { resolveParent, type RawBlock } from "./corrections.js";
import { segment } from "./segment.js";
import { getIslandProjection } from "./island-registry.js";

export interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const corrections = (doc: Doc, schema: Schema = defaultSchema): Repair[] => {
  // marker items from the shared segmentation pass, in document order, with effective type/parent already resolved
  const raws: RawBlock[] = segment(doc, [], { schema }).items.filter((i) => i.kind === "marker").map((i) => i.block);
  const byId = new Map(raws.map((b) => [key(b.id), b]));
  const out: Repair[] = [];
  let n = 0;
  for (const b of raws) {
    if (b.parent === undefined) continue;
    const corrected = resolveParent(b, byId, schema);
    if (corrected === undefined) {
      const reason = !byId.has(key(b.parent)) ? "orphaned-parent" : cycleOrInvalid(b, byId);
      out.push({ reason, markerId: b.id, tx: tx({ origin: "$repair", agent: "$repair" }, indent(doc, b.id, corrected ?? "root", pid("$repair", n++))) });
    }
  }
  out.push(...islandRepairs(doc, schema));
  return out;
};

// Recurse into island slot docs: structurally-invalid nesting *inside* a cell/slot must be
// repaired too, not just the top-level sequence. Each nested repair's op(s) get their `path`
// prefixed with the slot's address ([islandId, slotId]) so applying the tx routes into the
// right slot (mirrors applyOp's path-walk in ops.ts).
const islandRepairs = (doc: Doc, schema: Schema): Repair[] => {
  const out: Repair[] = [];
  for (const r of doc.store.runs()) {
    if (r.deleted || r.kind !== "island") continue;
    const slots = liveSlots(r);
    for (const { slotId, slotDoc } of slots) {
      const path: Path = [{ islandId: r.id, slotId }];
      for (const rep of corrections(slotDoc, schema)) out.push({ ...rep, tx: prefixPath(rep.tx, path) });
    }
    // The island's OWN structural repairs (e.g. merged-cell containment, once spans land):
    // the facet sees the whole IslandRun (not one slot at a time) and returns Repairs
    // addressed by `markerId`, same as every other Repair in this module. Locate which
    // live slot that marker actually lives in — offsetOf is null for a foreign id — and
    // path-prefix into THAT slot, mirroring the per-slot loop above (same [{islandId,
    // slotId}] shape); the difference is the slot is resolved by content, since this call
    // isn't itself per-slot the way the recursion above is.
    for (const rep of getIslandProjection(r.islandType)?.corrections(r) ?? []) {
      const home = slots.find(({ slotDoc: sd }) => offsetOf(sd, rep.markerId) !== null);
      if (home === undefined) continue; // facet referenced a marker outside any live slot: drop defensively
      out.push({ ...rep, tx: prefixPath(rep.tx, [{ islandId: r.id, slotId: home.slotId }]) });
    }
  }
  return out;
};

// Live slot docs for an island run: a registered type's own `liveSlots` (e.g. table:
// only cells at LIVE row/col intersections, tombstoned rows/cols excluded); an
// unregistered type falls back to every slot.
const liveSlots = (r: IslandRun): { slotId: string; slotDoc: Doc }[] =>
  getIslandProjection(r.islandType)?.liveSlots(r) ?? Object.entries(r.slots).map(([slotId, slotDoc]) => ({ slotId, slotDoc }));

const prefixPath = (t: Transaction, path: Path): Transaction => ({
  ...t,
  // Island-file is doc-level: no path to prefix (see mount.ts's host-binding twin).
  ops: t.ops.map((op): Op => op.op === "island-file" ? op : ({ ...op, path: [...path, ...(op.path ?? [])] })),
});

const cycleOrInvalid = (b: RawBlock, byId: ReadonlyMap<string, RawBlock>): string => {
  // walk parent chain: if it revisits b -> cycle; else invalid-nesting
  const seen = new Set([key(b.id)]);
  let cur = b.parent;
  while (cur) { if (seen.has(key(cur))) return "cycle"; seen.add(key(cur)); cur = byId.get(key(cur))?.parent; }
  return "invalid-nesting";
};
