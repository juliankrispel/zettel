import { arrayStore, resolveAnchor, offsetOf, type Doc, type Run, type MarkOp, type PositionId } from "@zettel/model";

// v1 editable block markerTypes. NOT "dateline" (reserved for Julian's hand — CLAUDE.md,
// Pin 7). NOT "h2" (its contents/nav uses a curated `shortTitle` attr, out of v1 scope —
// Finding 2).
export const EDITABLE_ROLES: ReadonlySet<string> = new Set([
  "abstract", "para", "quiet", "listingcap", "tablecap", "footnote", "ref", "footer",
  "board-card", "board-h3", "board-p", "h1", "subtitle",
]);

// Extract an editable region as a record-native sub-doc: [marker, ...consecutive text runs],
// reusing the record's own run objects/ids VERBATIM (so edits inside the sub-doc's editor
// reference record positions directly — no id-mapping layer). `null` if `markerId` doesn't
// name a live marker run, or its markerType isn't in EDITABLE_ROLES.
export const extractRegion = (full: Doc, markerId: PositionId): { subDoc: Doc; recordStart: number } | null => {
  const runs = [...full.store.runs()];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker" && !r.deleted && r.id.agent === markerId.agent && r.id.counter === markerId.counter) {
      if (!EDITABLE_ROLES.has(r.markerType)) return null;
      // LIVE offset of the marker itself (deleted runs contribute 0 to this space — matches
      // resolveAnchor below, which also resolves in live space). `offsetOf` returns null only
      // for a foreign/absent id; the marker was just matched above, so this can't happen here.
      const markerOffset = offsetOf(full, markerId);
      if (markerOffset === null) return null;
      const recordStart = markerOffset + 1;
      const texts: Run[] = [];
      let end = recordStart;
      // Gather the block's text: skip tombstoned runs (text OR marker/island — e.g. a
      // paragraph-merge leaves a dead marker mid-block) but keep scanning past them; stop only
      // at the next LIVE marker/island. Mirrors tools/homepage/src/record.ts's jsonToBlocks.
      for (let j = i + 1; j < runs.length; j++) {
        const rj = runs[j]!;
        if (rj.deleted) continue;
        if (rj.kind !== "text") break;
        texts.push(rj);
        end += rj.text.length;
      }
      const subRuns: Run[] = [r, ...texts];
      // Carry the block's mark ops — `add` AND `remove` — resolved (against `full`, via
      // resolveAnchor's LIVE offset space) into the block's live-offset range [recordStart, end).
      // This is LOCAL resolution against the full doc — it does NOT claim the sub-doc resolves
      // anchors identically to `full`; the sub-doc only reuses the same run ids, it never
      // replays ops.
      //
      // `remove` ops were once dropped here, which quietly broke folding: `attributesAt` resolves
      // a mark's live state by folding its ops, so an `add` whose retiring `remove` never arrived
      // stays live INSIDE the editor while the record says it is gone. Measured on the live
      // record 2026-07-26 — 4 retracted island glosses still painted their anchors, and on
      // "sequence of positions" the retracted one even outranked the real `import/html` gloss
      // under pidCompare (agent `julian` sorts above `import/html`), hiding live words behind a
      // dead empty one. A sub-doc must carry a mark's whole history or it does not know its state.
      const marks: MarkOp[] = full.markOps.filter((m) => {
        const s = resolveAnchor(full, m.start);
        const e = resolveAnchor(full, m.end);
        return s >= recordStart && e <= end;
      });
      return { subDoc: { store: arrayStore(subRuns), markOps: marks, unplaced: new Map() }, recordStart };
    }
  }
  return null;
};

// Map a sub-doc offset range back to the record's own offsets.
export const regionRange = (full: Doc, markerId: PositionId, subFrom: number, subTo: number): { from: number; to: number } => {
  const ex = extractRegion(full, markerId);
  if (!ex) throw new Error("region-doc: not an editable region");
  return { from: ex.recordStart + subFrom, to: ex.recordStart + subTo };
};
