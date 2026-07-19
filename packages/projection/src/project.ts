import { attributesAt, attrsEqual, cellKey, liveRowIds, liveColIds, arrayStore, type Doc, type PositionId } from "@zettel/model";
import type { BlockNode, InlineNode, ProjTree, TextNode } from "./tree.js";
import { resolveParent, type RawBlock } from "./corrections.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

export const project = (doc: Doc): ProjTree => {
  // 1. Segment into raw blocks with inline content; capture each block marker's offset.
  type Raw = { id: PositionId; markerType: string; parent: PositionId | undefined; inline: InlineNode[] };
  const raws: Raw[] = [];
  const ensure = (): Raw => {
    if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });
    return raws[raws.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted) continue; // tombstone: invisible to projection, contributes no live offset
    if (r.kind === "marker") {
      const attrs = attributesAt(doc, offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      raws.push({ id: r.id, markerType: blockType, parent, inline: [] });
      offset += 1; continue;
    }
    if (r.kind === "inline-object") { ensure().inline.push({ kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props }); offset += 1; continue; }
    if (r.kind === "island") {
      let slots: Record<string, ProjTree> = {};
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const rowIds = liveRowIds(r), colIds = liveColIds(r); // render only live rows/cols (tombstones excluded)
        grid = rowIds.map((rowId) => colIds.map((colId) => project(r.slots[cellKey(rowId, colId)] ?? { store: arrayStore([]), markOps: [] })));
      } else for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
      ensure().inline.push(grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots });
      offset += 1; continue;
    }
    // text: styled segments
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, a = attributesAt(doc, offset++);
      const inl = ensure().inline;
      const last = inl[inl.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, a)) inl[inl.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else inl.push({ kind: "text", text: ch, attrs: a } satisfies TextNode);
    }
  }
  if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });

  // 2. Correct parents.
  const byId = new Map<string, RawBlock>(raws.map((b) => [key(b.id), { id: b.id, blockType: b.markerType, parent: b.parent }]));
  const correctedParent = new Map<string, PositionId | undefined>();
  for (const b of raws) correctedParent.set(key(b.id), resolveParent({ id: b.id, blockType: b.markerType, parent: b.parent }, byId));

  // 3. Build forest in document order.
  const nodeOf = new Map<string, BlockNode & { _children: BlockNode[] }>();
  const nodes = raws.map((b) => { const n = { kind: "block" as const, blockType: b.markerType, id: b.id, inline: b.inline, children: [] as BlockNode[], _children: [] as BlockNode[] }; nodeOf.set(key(b.id), n); return n; });
  const roots: BlockNode[] = [];
  for (const n of nodes) {
    const cp = correctedParent.get(key(n.id));
    if (cp && nodeOf.has(key(cp))) nodeOf.get(key(cp))!._children.push(n);
    else roots.push(n);
  }
  // freeze _children into children
  const finalize = (n: BlockNode & { _children: BlockNode[] }): BlockNode => ({ kind: "block", blockType: n.blockType, id: n.id, inline: n.inline, children: n._children.map((c) => finalize(c as BlockNode & { _children: BlockNode[] })) });
  return { kind: "root", children: roots.map((n) => finalize(n as BlockNode & { _children: BlockNode[] })) };
};
