import { attributesAt, attrsEqual, cellKey, liveRowIds, liveColIds, arrayStore, type Doc, type PositionId } from "@zettel/model";
import type { BlockNode, InlineNode, ProjTree, TextNode } from "./tree.js";
import { resolveParent, type RawBlock } from "./corrections.js";
import { project } from "./project.js";

export type { RawBlock };

// One segment item per live run-slice, in document order. `segment` never merges or
// groups — that's `assembleForest`'s job, so per-chunk callers (the incremental
// projector, Task 6) can split the item stream at any boundary and still coalesce
// correctly downstream.
export type SegItem =
  | { readonly kind: "marker"; readonly block: RawBlock }
  | { readonly kind: "inline"; readonly node: InlineNode };

export interface Segmentation {
  readonly items: readonly SegItem[];
  // idKey (marker id / island id / inline-object id / text run's startId) -> first live offset.
  readonly firstOffsetOf: ReadonlyMap<string, number>;
}

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;
const key = (p: PositionId) => `${p.agent}:${p.counter}`;

// 1. Walk the run list once, skipping tombstones, emitting one SegItem per marker /
// inline-object / island, and one SegItem per character for text runs (pre-merge).
export const segment = (doc: Doc): Segmentation => {
  const items: SegItem[] = [];
  const firstOffsetOf = new Map<string, number>();
  let offset = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted) continue; // tombstone: invisible to projection, contributes no live offset
    if (r.kind === "marker") {
      firstOffsetOf.set(key(r.id), offset);
      const attrs = attributesAt(doc, offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      items.push({ kind: "marker", block: { id: r.id, blockType, parent } });
      offset += 1; continue;
    }
    if (r.kind === "inline-object") {
      firstOffsetOf.set(key(r.id), offset);
      items.push({ kind: "inline", node: { kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props } });
      offset += 1; continue;
    }
    if (r.kind === "island") {
      firstOffsetOf.set(key(r.id), offset);
      let slots: Record<string, ProjTree> = {};
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const rowIds = liveRowIds(r), colIds = liveColIds(r); // render only live rows/cols (tombstones excluded)
        grid = rowIds.map((rowId) => colIds.map((colId) => project(r.slots[cellKey(rowId, colId)] ?? { store: arrayStore([]), markOps: [] })));
      } else for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = project(slotDoc);
      items.push({ kind: "inline", node: grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots } });
      offset += 1; continue;
    }
    // text: one inline item per character (pre-seam-merge)
    if (!firstOffsetOf.has(key(r.startId))) firstOffsetOf.set(key(r.startId), offset);
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, a = attributesAt(doc, offset++);
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: a } });
    }
  }
  return { items, firstOffsetOf };
};

// 2. Seam-merge adjacent same-attrs text nodes, group inline items into blocks at
// marker boundaries (falling back to one IMPLICIT paragraph when there's no leading
// marker), correct parents, and build the block forest in document order.
export const assembleForest = (items: readonly SegItem[]): ProjTree => {
  type Raw = { id: PositionId; markerType: string; parent: PositionId | undefined; inline: InlineNode[] };
  const raws: Raw[] = [];
  const ensure = (): Raw => {
    if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });
    return raws[raws.length - 1]!;
  };
  for (const item of items) {
    if (item.kind === "marker") {
      raws.push({ id: item.block.id, markerType: item.block.blockType, parent: item.block.parent, inline: [] });
      continue;
    }
    const node = item.node;
    const inl = ensure().inline;
    if (node.kind === "text") {
      const last = inl[inl.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, node.attrs)) inl[inl.length - 1] = { kind: "text", text: last.text + node.text, attrs: last.attrs };
      else inl.push(node satisfies TextNode);
    } else {
      inl.push(node);
    }
  }
  if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: "paragraph", parent: undefined, inline: [] });

  // Correct parents.
  const byId = new Map<string, RawBlock>(raws.map((b) => [key(b.id), { id: b.id, blockType: b.markerType, parent: b.parent }]));
  const correctedParent = new Map<string, PositionId | undefined>();
  for (const b of raws) correctedParent.set(key(b.id), resolveParent({ id: b.id, blockType: b.markerType, parent: b.parent }, byId));

  // Build forest in document order.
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
