import { arrayStore, resolveAnchor, type Doc, type Run, type MarkOp, type PositionId } from "@zettel/model";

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
  let off = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker" && !r.deleted && r.id.agent === markerId.agent && r.id.counter === markerId.counter) {
      if (!EDITABLE_ROLES.has(r.markerType)) return null;
      const recordStart = off + 1;
      const texts: Run[] = [];
      let end = recordStart;
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) {
        const t = runs[j] as Run & { kind: "text" };
        texts.push(t);
        end += t.text.length;
      }
      const subRuns: Run[] = [r, ...texts];
      // Carry the block's `add` mark ops, resolved into the block's live-offset range. Anchors
      // resolve by PositionId, so they resolve identically against the sub-doc (which reuses
      // the exact same run ids) — no offset remapping needed.
      const marks: MarkOp[] = full.markOps.filter((m) => {
        if (m.action !== "add") return false;
        const s = resolveAnchor(full, m.start);
        const e = resolveAnchor(full, m.end);
        return s >= recordStart && e <= end;
      });
      return { subDoc: { store: arrayStore(subRuns), markOps: marks }, recordStart };
    }
    off += r.kind === "text" ? r.text.length : 1;
  }
  return null;
};

// Map a sub-doc offset range back to the record's own offsets.
export const regionRange = (full: Doc, markerId: PositionId, subFrom: number, subTo: number): { from: number; to: number } => {
  const ex = extractRegion(full, markerId);
  if (!ex) throw new Error("region-doc: not an editable region");
  return { from: ex.recordStart + subFrom, to: ex.recordStart + subTo };
};
