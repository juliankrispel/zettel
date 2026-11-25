import type { Doc } from "./doc.js";
import { pidEquals, serializePositionId, type PositionId } from "./ids.js";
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
      // `runsFrom` STARTS AT THE RUN CONTAINING `id`, not necessarily at `id` itself — after a
      // serialize/load round trip the runs are coalesced differently from an incrementally built
      // document, so a block's own marker can arrive second, behind the tail of the block before
      // it. Reading that leading run as "this block does not begin with a marker" dropped the
      // block entirely and silently: `bodyReadings` returned one row for a two-block document,
      // which took out the shelf's arrangement groups (7 tests) with no error anywhere.
      //
      // So the marker is FOUND rather than assumed: everything before this block's own marker is
      // somebody else's content and is skipped, and only then does the fold begin.
      if (type === null && !(run.kind === "marker" && pidEquals(run.id, id))) continue;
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
