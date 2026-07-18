import type { Doc, PositionId } from "@zettel/model";
import type { BlockNode, ProjTree, TextNode } from "./tree.js";

const IMPLICIT = { agent: "$implicit", counter: 0 } as const;

export const project = (doc: Doc): ProjTree => {
  const blocks: { blockType: string; id: PositionId; text: string }[] = [];
  const ensureBlock = () => {
    if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, text: "" });
    return blocks[blocks.length - 1]!;
  };
  for (const r of doc.runs) {
    if (r.kind === "marker" && r.markerType === "paragraph") {
      blocks.push({ blockType: "paragraph", id: r.id, text: "" });
    } else if (r.kind === "text") {
      ensureBlock().text += r.text;
    }
    // other marker types: ignored at M0 (slice 4 handles nesting)
  }
  if (blocks.length === 0) blocks.push({ blockType: "paragraph", id: IMPLICIT, text: "" });
  const children: BlockNode[] = blocks.map((b) => ({
    kind: "block", blockType: b.blockType, id: b.id,
    children: b.text ? [{ kind: "text", text: b.text } satisfies TextNode] : [],
  }));
  return { kind: "root", children };
};
