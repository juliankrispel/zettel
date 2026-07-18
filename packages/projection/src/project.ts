import { attributesAt, attrsEqual, cellKey, type Doc, type PositionId } from "@zettel/model";
import type { BlockNode, InlineNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;

export const project = (doc: Doc): ProjTree => {
  type B = { blockType: string; id: PositionId; children: InlineNode[] };
  const blocks: B[] = [];
  const ensure = (): B => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, children: [] });
    return blocks[blocks.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") { blocks.push({ blockType: "paragraph", id: r.id, children: [] }); offset += 1; continue; }
    if (r.kind === "marker") { offset += 1; continue; }
    if (r.kind === "inline-object") { ensure().children.push({ kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props }); offset += 1; continue; }
    if (r.kind === "island") {
      const slots: Record<string, ProjTree> = {};
      for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const { rowIds, colIds } = r.props as unknown as { rowIds: PositionId[]; colIds: PositionId[] };
        const emptyCell: ProjTree = { kind: "root", children: [] };
        grid = rowIds.map((rowId) => colIds.map((colId) => {
          const cellSlot = r.slots[cellKey(rowId, colId)];
          return cellSlot !== undefined ? project(cellSlot) : emptyCell;
        }));
      }
      ensure().children.push(grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
      offset += 1; continue;
    }
    // text run: split into styled segments by attributesAt
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, attrs = attributesAt(doc, offset++);
      const kids = ensure().children;
      const last = kids[kids.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, attrs)) kids[kids.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else kids.push({ kind: "text", text: ch, attrs } satisfies TextNode);
    }
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, children: [] });
  return { kind: "root", children: blocks.map((b) => ({ kind: "block", blockType: b.blockType, id: b.id, children: b.children })) };
};
