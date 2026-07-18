import type { PositionId } from "./ids.js";
import type { SlotId } from "./props.js";
import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";

export interface IslandStep {
  readonly islandId: PositionId;
  readonly slotId: SlotId;
}
export type Path = readonly IslandStep[];

const EMPTY_DOC: Doc = { runs: [], markOps: [] };
const pk = (p: PositionId) => `${p.agent}:${p.counter}`;
export const cellKey = (rowId: PositionId, colId: PositionId): SlotId => `${pk(rowId)}|${pk(colId)}`;

export interface TableProps {
  readonly rowIds: readonly PositionId[];
  readonly colIds: readonly PositionId[];
}

export const tableIsland = (
  id: PositionId,
  rowIds: readonly PositionId[],
  colIds: readonly PositionId[],
  cells: Readonly<Record<SlotId, Doc>> = {},
): IslandRun => ({
  kind: "island",
  id,
  islandType: "table",
  props: { rowIds, colIds },
  slots: cells,
});

export const cellAt = (island: IslandRun, rowId: PositionId, colId: PositionId): Doc =>
  island.slots[cellKey(rowId, colId)] ?? EMPTY_DOC;

export const tableCells = (
  island: IslandRun,
): { rowId: PositionId; colId: PositionId; doc: Doc }[] => {
  const { rowIds, colIds } = island.props as unknown as TableProps;
  const out: { rowId: PositionId; colId: PositionId; doc: Doc }[] = [];
  for (const rowId of rowIds) for (const colId of colIds) out.push({ rowId, colId, doc: cellAt(island, rowId, colId) });
  return out;
};
