// A test-only island type: one `body` slot, one declared attribute (`flag`, a mark on the
// island's position) and an id-range prop. Core tests use it as an island type with registered
// projection code.
import { arrayStore, defineIsland, setIslandAttr } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, MarkChange } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";

const BODY: SlotId = "body";

export const PROBE_TYPE = "test-probe";

// The probe's one attribute. Read only under a schema that lists this definition (`testSchema`).
export const probeDefinition = defineIsland(PROBE_TYPE, { attrs: { flag: "boolean" } });

export interface ProbeProps {
  readonly ranges?: readonly { readonly id: PositionId; readonly length: number }[];
}

export const probeIsland = (id: PositionId, body: Doc, props: ProbeProps = {}): IslandRun => ({
  kind: "island",
  id,
  islandType: PROBE_TYPE,
  props: props as Readonly<Record<string, unknown>>,
  slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

export const setFlag = (islandId: PositionId, id: PositionId, value: boolean): MarkChange =>
  setIslandAttr(islandId, "flag", value, id);

const projectProbe = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): Omit<IslandNode, "attrs"> => ({
  kind: "island",
  id: island.id,
  islandType: island.islandType,
  props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

export const registerProbeIsland = (): void => {
  defineIslandProjection(PROBE_TYPE, {
    project: (island, projectSlot) => projectProbe(island, projectSlot),
    liveSlots: (island) => [{ slotId: BODY, slotDoc: bodyDoc(island) }],
    corrections: (): Repair[] => [],
  });
};
