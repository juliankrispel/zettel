/// <reference lib="dom" />
import { arrayStore, defineIslandModel } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";

const BODY: SlotId = "body";

export interface GlossProps { readonly variant: "gloss" | "xrefgloss" }

export const glossIsland = (id: PositionId, body: Doc, variant: "gloss" | "xrefgloss"): IslandRun => ({
  kind: "island", id, islandType: "gloss", props: { variant }, slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

const projectGloss = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island", id: island.id, islandType: island.islandType, props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

const liveGlossSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: BODY, slotDoc: bodyDoc(island) },
];

export const registerGlossIsland = (): void => {
  defineIslandModel("gloss", { applyChange: (island) => island, fieldTouches: {} });
  defineIslandProjection("gloss", {
    project: (island, projectSlot) => projectGloss(island, projectSlot),
    liveSlots: (island) => liveGlossSlots(island),
    corrections: (): Repair[] => [],
  });
};
