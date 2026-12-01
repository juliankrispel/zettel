// A test-only island type: one `body` slot, one declared attribute (`flag`, a mark on the
// island's position) and an id-range prop.
import { defineIsland, setIslandAttr } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, MarkChange } from "@zettel/model";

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

export const setFlag = (islandId: PositionId, id: PositionId, value: boolean): MarkChange =>
  setIslandAttr(islandId, "flag", value, id);
