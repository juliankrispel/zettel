import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import type { PositionId } from "./ids.js";
import type { MarkOp } from "./marks.js";

/**
 * THE WHOLE-RECORD DOOR -- the sanctioned home for reads that are O(record) BY INTENT: find,
 * export, fsck, stat, audits. Not a fast path, not a fallback, not an apology.
 *
 * NAMING: this is NOT "the unbounded door". That name is already occupied, correctly, by
 * `store.runs()` -- the door `Reading` structurally lacks, asserted at EXACTLY ZERO calls in
 * reading-migration.test.ts and reading.test.ts. Second arrival renames.
 *
 * NOT A FALLBACK, AND DELIBERATELY NOT ROUTED THROUGH `FallbackSink`. A `Fallback` means a fast
 * path DECLINED; fallback.ts is explicit that a count is meaningful only relative to the fast
 * path that declined. A sanctioned whole-record read declines nothing -- there was never a fast
 * path it fell back from. Routing these through FallbackSink would be a category error with a
 * counter attached, and would start feeding sanctioned traffic into every zero-assertion that
 * did not get amended -- quietly wrong in the permissive direction. When a runtime count is
 * wanted, it gets its OWN sink; that decision is already made (spec D6), so do not re-derive it.
 *
 * WHY THIS MODULE EXISTS BEFORE IT HAS MANY CALLERS: its singleness IS the future sink's
 * insertion point. One named door means adding a count later is one edit at one site, by
 * construction. That is what makes the deferral free rather than merely small. Do not add an
 * optional sink parameter now "so it's ready" -- the door itself is the provision.
 */

/** Every run in the record, tombstones included. O(record), by intent. */
export const allRuns = (doc: Doc): readonly Run[] => [...doc.store.runs()];

/** The ids of the document's live block markers, in document order. O(slot document), by intent:
 *  the renderer calls it only when that slot's document changed. */
export const liveBlockIds = (doc: Doc): PositionId[] =>
  allRuns(doc).flatMap((r) => (r.kind === "marker" && r.deleted !== true ? [r.id] : []));

/** The record's whole mark log. O(mark log), by intent. */
export const allMarkOps = (doc: Doc): readonly MarkOp[] => doc.markOps;
