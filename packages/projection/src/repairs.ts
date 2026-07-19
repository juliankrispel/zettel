import { indent, tx, pid, type Doc, type PositionId, type Transaction } from "@zettel/model";
import { resolveParent, type RawBlock } from "./corrections.js";
import { segment } from "./segment.js";

export interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const corrections = (doc: Doc): Repair[] => {
  // marker items from the shared segmentation pass, in document order, with effective type/parent already resolved
  const raws: RawBlock[] = segment(doc).items.filter((i) => i.kind === "marker").map((i) => i.block);
  const byId = new Map(raws.map((b) => [key(b.id), b]));
  const out: Repair[] = [];
  let n = 0;
  for (const b of raws) {
    if (b.parent === undefined) continue;
    const corrected = resolveParent(b, byId);
    if (corrected === undefined) {
      const reason = !byId.has(key(b.parent)) ? "orphaned-parent" : cycleOrInvalid(b, byId);
      out.push({ reason, markerId: b.id, tx: tx({ origin: "$repair", agent: "$repair" }, indent(doc, b.id, corrected ?? "root", pid("$repair", n++))) });
    }
  }
  return out;
};

const cycleOrInvalid = (b: RawBlock, byId: ReadonlyMap<string, RawBlock>): string => {
  // walk parent chain: if it revisits b -> cycle; else invalid-nesting
  const seen = new Set([key(b.id)]);
  let cur = b.parent;
  while (cur) { if (seen.has(key(cur))) return "cycle"; seen.add(key(cur)); cur = byId.get(key(cur))?.parent; }
  return "invalid-nesting";
};
