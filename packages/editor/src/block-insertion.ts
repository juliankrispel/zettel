import {
  applyOp, attributesAt, marker, offsetOf, parsePositionId, pidEquals, positionCount,
  readingOf, serializePositionId, spliceAt, text, turnInto,
  type Allocator, type Doc, type Op, type PositionId,
} from "@zettel/model";
import { tableIsland } from "@zettel/island-table";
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

/** Pure construction; callers commit once through dispatchRoot. */
export const blockInsertionOps = (
  doc: Doc, alloc: Allocator, kind: "table" | "details", site: InsertionSite,
): { ops: Op[]; select: Sel } | null => {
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
      if (readingOf(applyOp(doc, convert)).blockInfo(host)?.type !== "paragraph") return null;
      ops.push(convert);
    }
    ops.push(spliceAt(doc, current.offset, 0, [tableIsland(island, rows, columns)]));
    // First-cell focus metadata awaits the selection-seam ruling; this is the root landing.
    return { ops, select: { lo: current.offset, hi: current.offset } };
  }
  const summary = "Details";
  const id = alloc.alloc(1)[0]!;
  const summaryId = alloc.alloc(summary.length)[0]!;
  const bodyId = alloc.alloc(1)[0]!;
  const op = spliceAt(doc, current.offset - 1, 1, [
    marker(id, "details", {}, current.parent === "root" ? undefined : current.parent),
    text(summaryId, summary), marker(bodyId, "paragraph", {}, id),
  ], undefined, undefined, alloc.alloc(1)[0]!);
  const after = applyOp(doc, op);
  // A delete is a bid. Refuse the whole replacement if the old host would survive.
  if (!after.store.isDeleted(host)) return null;
  const start = offsetOf(after, id)! + 1;
  return { ops: [op], select: { lo: start, hi: start + summary.length } };
};
