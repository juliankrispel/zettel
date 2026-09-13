import {
  anchorAt, arrayStore, resolveAnchor, serializePositionId, scopedReading, retiredSet, isLiveClaim,
  blockContent, type Doc, type PositionId,
} from "@zettel/model";
import { segment, mergeInline } from "./segment.js";
import type { BlockNode } from "./tree.js";

// A block fold uses the same segmentation as a whole projection. Only its input is narrowed:
// stable claims are selected once per structural/mark version, then clipped into this block's
// live coordinate space. No incrementally maintained mark index or second rendering rule lives here.
export const readBlockProjection = (doc: Doc, id: PositionId): { block: BlockNode; width: number } | null => {
  const offset = doc.store.offsetOf(id);
  if (offset === null || doc.store.isDeleted(id)) return null;
  const content = blockContent(doc, id);
  if (content === null) return null;
  const { runs, width } = content;
  const key = serializePositionId(id);
  const claims = scopedReading(doc, `projection:block-claims:${key}`, ["structure", "marks"], () => {
    // Resolve the history once even on a cold full-body read. Re-resolving it per block
    // would recreate 0.57.1's blocks-times-history position-lookup cost at startup.
    const standing = scopedReading(doc, "projection:standing-claims", ["sequence", "marks"], () => {
      const retired = retiredSet(doc.markOps);
      return doc.markOps.filter(op => isLiveClaim(op, retired)).map(op => ({ op,
        from: resolveAnchor(doc, op.start), to: resolveAnchor(doc, op.end),
        foreign: [op.start.ref, op.end.ref].some(ref => typeof ref === "object" && doc.store.offsetOf(ref) === null),
      }));
    });
    // Include a collapsed claim at either boundary: typing can give it width without changing
    // its stable relationship to the block. Foreign refs stay candidates for the same reason.
    return standing.filter(claim => claim.foreign || (claim.from <= offset + width && claim.to >= offset))
      .map(claim => claim.op);
  });
  const local: Doc = { store: arrayStore(runs), markOps: [], unplaced: doc.unplaced };
  const clip = (n: number) => Math.max(0, Math.min(width, n - offset));
  const marked: Doc = { ...local, markOps: claims.map(op => ({ ...op,
    start: anchorAt(local, clip(resolveAnchor(doc, op.start)), "before"),
    end: anchorAt(local, clip(resolveAnchor(doc, op.end)), "before"),
  })) };
  const items = segment(marked).items;
  const marker = items[0];
  if (marker?.kind !== "marker") return null;
  const { parent: _parent, ...props } = marker.block;
  return { block: { kind: "block", ...props,
    inline: mergeInline(items.flatMap(item => item.kind === "inline" ? [item.node] : [])), children: [],
  }, width };
};
