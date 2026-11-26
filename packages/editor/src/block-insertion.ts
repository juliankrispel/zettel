import {
  applyOp, attributesAt, doc as createDoc, marker, offsetOf, parsePositionId, pidEquals, positionCount,
  readingOf, serializePositionId, spliceAt, text, turnInto,
  type Allocator, type Doc, type Op, type PositionId,
} from "@zettel/model";
import { cellKey, tableIsland } from "@zettel/island-table";
import { canContain } from "@zettel/projection";
import type { ActiveSelection, Sel } from "@zettel/view-dom";

const BLOCK_TYPES = {
  paragraph: "paragraph", heading: "heading", "heading-2": "heading-2", "heading-3": "heading-3",
  list: "list", "ordered-list": "ordered-list", "todo-list": "list", blockquote: "blockquote",
  code: "code", table: "paragraph", details: "details",
} as const;
export type InsertionKind = keyof typeof BLOCK_TYPES;
export interface InsertionSite {
  readonly block: string;
  readonly parent: PositionId | "root";
  readonly offset: number;
  readonly kinds: readonly InsertionKind[];
}

/** One eligibility oracle for reveal, open and choose. Root writes never adopt a slot offset. */
export const insertionSiteAt = (doc: Doc, sel: ActiveSelection | null): InsertionSite | null => {
  if (sel === null || sel.path.length !== 0 || sel.from !== sel.to
    || !Number.isInteger(sel.from) || sel.from < 0 || sel.from > positionCount(doc)) return null;
  const reading = readingOf(doc);
  const id = reading.blockAt(sel.from);
  if (id === null) return null;
  const block = reading.blockInfo(id);
  if (block === null || reading.hasChildren(id) || sel.from !== block.off + 1) return null;
  // Text readings omit islands/inline objects. Inspect the next live run so an image-only
  // paragraph cannot be mistaken for an empty line.
  let first = true;
  for (const run of doc.store.runsFrom(id)) {
    if (run.deleted) continue;
    if (first) { first = false; continue; }
    if (run.kind !== "marker") return null;
    break;
  }
  const seen = new Set<string>();
  let ancestor = block;
  for (;;) {
    const key = serializePositionId(ancestor.markerId);
    if (seen.has(key) || attributesAt(doc, ancestor.off)["kind"] === "question"
      || ancestor.type === "marginalia") return null;
    seen.add(key);
    if (ancestor.parent === "root") break;
    const parent = reading.blockInfo(ancestor.parent);
    if (parent === null) return null;
    ancestor = parent;
  }
  const parentType = block.parent === "root" ? "root" : reading.blockInfo(block.parent)!.type;
  const kinds = (Object.keys(BLOCK_TYPES) as InsertionKind[])
    .filter((kind) => canContain(parentType, BLOCK_TYPES[kind]));
  if (kinds.length === 0) return null;
  return { block: serializePositionId(id), parent: block.parent, offset: block.off + 1, kinds };
};

/**
 * Pure construction; callers commit once through dispatchRoot.
 *
 * `clock` is the clock the commit will carry: the engine's next clock (`TxnLoop.nextClock()`), or
 * `Math.min(highClock(doc) + 1, MAX_CLOCK)` when no loop is in reach. Both trial applies below resolve at it, so a
 * trial sees the registers exactly as the commit will; at clock 0 a trial loses to any stamp the
 * engine already wrote and the insertion is refused although the commit would win.
 */
export const blockInsertionOps = (
  doc: Doc, alloc: Allocator, kind: "table" | "details", site: InsertionSite, clock: number,
): { ops: Op[]; select: Sel; focus?: { island: string; slot: string } } | null => {
  const current = insertionSiteAt(doc, { from: site.offset, to: site.offset, path: [] });
  if (current === null || current.block !== site.block || !current.kinds.includes(kind)
    || (current.parent === "root" || site.parent === "root"
      ? current.parent !== site.parent : !pidEquals(current.parent, site.parent))) return null;
  const host = parsePositionId(current.block);
  if (kind === "table") {
    const island = alloc.alloc(1)[0]!;
    const rows = alloc.alloc(3);
    const columns = alloc.alloc(3);
    const ops: Op[] = [];
    if (readingOf(doc).blockInfo(host)!.type !== "paragraph") {
      const convert = turnInto(doc, host, "paragraph", alloc.alloc(1)[0]!);
      if (readingOf(applyOp(doc, convert, undefined, clock)).blockInfo(host)?.type !== "paragraph") return null;
      ops.push(convert);
    }
    const firstCell = cellKey(rows[0]!, columns[0]!);
    // Persist the first cell's paragraph in this insertion. Otherwise the view's
    // compatibility focus handler would materialise it in a second transaction.
    const cells = { [firstCell]: createDoc(marker(alloc.alloc(1)[0]!, "paragraph")) };
    ops.push(spliceAt(doc, current.offset, 0, [tableIsland(island, rows, columns, cells)]));
    const islandKey = `${island.agent}:${island.counter}`;
    return {
      ops, select: { lo: current.offset, hi: current.offset },
      focus: { island: islandKey, slot: `${islandKey}|${firstCell}` },
    };
  }
  const summary = "Details";
  const id = alloc.alloc(1)[0]!;
  const summaryId = alloc.alloc(summary.length)[0]!;
  const bodyId = alloc.alloc(1)[0]!;
  const op = spliceAt(doc, current.offset - 1, 1, [
    marker(id, "details", {}, current.parent === "root" ? undefined : current.parent),
    text(summaryId, summary), marker(bodyId, "paragraph", {}, id),
  ], undefined, undefined, alloc.alloc(1)[0]!);
  const after = applyOp(doc, op, undefined, clock);
  // A delete is a bid. Refuse the whole replacement if the old host would survive.
  if (!after.store.isDeleted(host)) return null;
  const start = offsetOf(after, id)! + 1;
  return { ops: [op], select: { lo: start, hi: start + summary.length } };
};
