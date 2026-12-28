import type { History } from "@zettel/model";
import type { AnchorSel } from "./selection-model.js";

/** Durable selection endpoints attached to one `History` edit unit (`unitId`). */
export interface UndoSelectionRecord<Owner = undefined> {
  readonly unitId: string;
  readonly before: AnchorSel;
  readonly after: AnchorSel;
  readonly owner: Owner;
  readonly ownerBefore: Owner;
}

/** Anchor-backed undo/redo selection store keyed by `HistoryEntry.unitId`.
 *  Unlike parallel raw-offset undo/redo stacks, entries are looked up by the exact `targetUnit`
 *  `History` just undid or redid, stay aligned across repair units, and re-resolve via durable
 *  `Anchor`s across concurrent remote edits. */
export interface UndoSelectionStore<Owner = undefined> {
  /** Records (or updates, when a coalesced burst appends to the same `unitId`) the durable before
   *  and after selection anchors for `unitId`. On a coalesced update, the original `before` and
   *  `ownerBefore` are preserved while `after` and `owner` advance. */
  record(unitId: string, before: AnchorSel, after: AnchorSel, owner: Owner, ownerBefore?: Owner): void;
  /** Looks up the selection record for `unitId`, or undefined if the unit carried none (e.g. a
   *  structural repair unit). */
  get(unitId: string): UndoSelectionRecord<Owner> | undefined;
  /** Drops records whose `unitId` is no longer present in `history.log`. */
  prune(history: History): void;
  /** Current number of tracked unit records. */
  size(): number;
}

export const createUndoSelectionStore = <Owner = undefined>(): UndoSelectionStore<Owner> => {
  const byUnit = new Map<string, UndoSelectionRecord<Owner>>();

  return {
    record(unitId, before, after, owner, ownerBefore = owner) {
      const existing = byUnit.get(unitId);
      if (existing !== undefined) {
        byUnit.set(unitId, {
          unitId,
          before: existing.before,
          after,
          owner,
          ownerBefore: existing.ownerBefore,
        });
      } else {
        byUnit.set(unitId, { unitId, before, after, owner, ownerBefore });
      }
    },
    get(unitId) {
      return byUnit.get(unitId);
    },
    prune(history) {
      if (byUnit.size <= history.maxDepth) return;
      const live = new Set<string>();
      for (const e of history.log) {
        if (e.kind === "edit") live.add(e.unitId);
        if (e.targetUnit !== undefined) live.add(e.targetUnit);
      }
      for (const key of byUnit.keys()) {
        if (!live.has(key)) byUnit.delete(key);
      }
    },
    size() {
      return byUnit.size;
    },
  };
};

/** The `targetUnit` of the undo/redo entry `History` just appended, if any. */
export const lastTargetUnit = (history: History): string | undefined =>
  history.log.at(-1)?.targetUnit;

/** The `unitId` of the edit entry `History` just committed, if any. */
export const lastCommitUnit = (history: History): string | undefined => {
  const tail = history.log.at(-1);
  return tail?.kind === "edit" ? tail.unitId : undefined;
};
