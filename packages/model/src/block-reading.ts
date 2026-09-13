import type { Doc } from "./doc.js";
import { serializePositionId, type PositionId } from "./ids.js";
import type { Run } from "./runs.js";
import { scopedReading } from "./scoped-reading.js";

// One bounded fold, shared by plain block readings, quoted ranges and rich projection. Absolute
// offsets are deliberately absent: a block can move without changing any of its own content.
export const blockContent = (doc: Doc, id: PositionId) => scopedReading(doc,
  `model:block-content:${serializePositionId(id)}`, [`block:${serializePositionId(id)}`], () => {
    if (doc.store.offsetOf(id) === null || doc.store.isDeleted(id)) return null;
    const runs: Run[] = [];
    let type: string | null = null;
    let text = "", materialized = "";
    for (const run of doc.store.runsFrom(id)) {
      if (!run.deleted && run.kind === "marker") {
        if (type !== null) break;
        type = run.markerType;
      } else if (type === null) return null;
      runs.push(run);
      if (run.deleted) continue;
      if (run.kind === "text") text += run.text;
      materialized += run.kind === "text" ? run.text : run.kind === "marker" ? " " : "￼";
    }
    return type === null ? null : { type, text, materialized, runs, width: materialized.length };
  });
