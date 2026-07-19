import { attributesAt, indent, tx, pid, type Doc, type PositionId, type Transaction } from "@zettel/model";
import { resolveParent, type RawBlock } from "./corrections.js";

export interface Repair { readonly reason: string; readonly markerId: PositionId; readonly tx: Transaction }
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const corrections = (doc: Doc): Repair[] => {
  // rebuild raw blocks (marker id, effective type, effective parent) in document order
  const raws: RawBlock[] = [];
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") {
      const a = attributesAt(doc, offset);
      const blockType = typeof a["blockType"] === "string" ? (a["blockType"] as string) : r.markerType;
      const pv = a["parent"];
      const parent = pv === "root" ? undefined : (pv as PositionId | undefined) ?? r.parent;
      raws.push({ id: r.id, blockType, parent });
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  const byId = new Map(raws.map((b) => [key(b.id), b]));
  const out: Repair[] = [];
  let n = 0;
  for (const b of raws) {
    if (b.parent === undefined) continue;
    const corrected = resolveParent(b, byId);
    if (corrected === undefined || !equalPid(corrected, b.parent)) {
      const reason = !byId.has(key(b.parent)) ? "orphaned-parent" : cycleOrInvalid(b, byId);
      out.push({ reason, markerId: b.id, tx: tx({ origin: "$repair", agent: "$repair" }, indent(doc, b.id, corrected ?? "root", pid("$repair", n++))) });
    }
  }
  return out;
};

const equalPid = (a: PositionId, b: PositionId) => a.agent === b.agent && a.counter === b.counter;
const cycleOrInvalid = (b: RawBlock, byId: ReadonlyMap<string, RawBlock>): string => {
  // walk parent chain: if it revisits b -> cycle; else invalid-nesting
  const seen = new Set([key(b.id)]);
  let cur = b.parent;
  while (cur) { if (seen.has(key(cur))) return "cycle"; seen.add(key(cur)); cur = byId.get(key(cur))?.parent; }
  return "invalid-nesting";
};
