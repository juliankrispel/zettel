import { attributesAt, type Doc, type PositionId, type Attrs } from "@zettel/model";
import type { BlockNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;
const sameAttrs = (a: Attrs, b: Attrs): boolean => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

export const project = (doc: Doc): ProjTree => {
  // 1. Walk runs, assigning each text position an absolute offset; collect blocks with their text-offset spans.
  const blocks: { blockType: string; id: PositionId; offsets: number[] }[] = [];
  const ensure = () => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, offsets: [] });
    return blocks[blocks.length - 1]!;
  };
  let offset = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") { blocks.push({ blockType: "paragraph", id: r.id, offsets: [] }); offset += 1; continue; }
    if (r.kind === "marker") { offset += 1; continue; }
    for (let i = 0; i < r.text.length; i++) ensure().offsets.push(offset++);
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, offsets: [] });

  // 2. Group each block's positions into contiguous same-attributes text segments.
  const children: BlockNode[] = blocks.map((b) => {
    const segs: TextNode[] = [];
    for (const o of b.offsets) {
      const ch = charAt(doc, o);
      const attrs = attributesAt(doc, o);
      const last = segs[segs.length - 1];
      if (last && sameAttrs(last.attrs, attrs)) segs[segs.length - 1] = { kind: "text", text: last.text + ch, attrs: last.attrs };
      else segs.push({ kind: "text", text: ch, attrs });
    }
    return { kind: "block", blockType: b.blockType, id: b.id, children: segs };
  });
  return { kind: "root", children };
};

// The single UTF-16 unit at an absolute offset (text positions only reach here).
const charAt = (doc: Doc, offset: number): string => {
  let acc = 0;
  for (const r of doc.runs) {
    const len = r.kind === "text" ? r.text.length : 1;
    if (offset < acc + len) return r.kind === "text" ? r.text[offset - acc]! : "";
    acc += len;
  }
  return "";
};
