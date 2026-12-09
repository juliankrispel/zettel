import { indent, tx, pid, type Doc, type Op, type Path, type PositionId, type Schema, type Transaction } from "@zettel/model";
import { resolveParent, type RawBlock } from "@zettel/projection/src/corrections.js";
import { segment } from "@zettel/projection/src/segment.js";
import { kitSchema } from "@zettel/test-islands/bound";

// The transactions that would rewrite a document's stored structure to the one `project` reads:
// one per block whose stored parent the projection corrects, and per such block inside an island's
// slots. The fuzz and its tests use it to name what the projection corrected; core never repairs
// a document, it only reads it.
export interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }
const key = (p: PositionId) => `${p.peer}:${p.counter}`;

export const corrections = (doc: Doc, schema: Schema = kitSchema): Repair[] => {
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
      out.push({ reason, markerId: b.id, tx: tx({ origin: "$repair", peer: "$repair" }, indent(doc, b.id, corrected ?? "root", pid("$repair", n++))) });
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
    for (const [slotId, slotDoc] of Object.entries(r.slots)) {
      const path: Path = [{ islandId: r.id, slotId }];
      for (const rep of corrections(slotDoc, schema)) out.push({ ...rep, tx: prefixPath(rep.tx, path) });
    }
  }
  return out;
};

const prefixPath = (t: Transaction, path: Path): Transaction => ({
  ...t,
  ops: t.ops.map((op): Op => ({ ...op, path: [...path, ...(op.path ?? [])] })),
});

const cycleOrInvalid = (b: RawBlock, byId: ReadonlyMap<string, RawBlock>): string => {
  // walk parent chain: if it revisits b -> cycle; else invalid-nesting
  const seen = new Set([key(b.id)]);
  let cur = b.parent;
  while (cur) { if (seen.has(key(cur))) return "cycle"; seen.add(key(cur)); cur = byId.get(key(cur))?.parent; }
  return "invalid-nesting";
};
