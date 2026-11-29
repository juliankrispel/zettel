// A test-only island type: one `body` slot, a last-writer-wins `flag` prop, and an id-range prop.
// Core tests use it as "a second registered island type that is not the table", and its
// `idsInProps` throws on malformed props so tests can prove the clock walk never calls a facet.
import { arrayStore, defineIslandModel, stampCompare, withClock } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange, Allocator, Stamp } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";

const BODY: SlotId = "body";

export const PROBE_TYPE = "test-probe";

export interface ProbeProps {
  readonly flag?: boolean;
  readonly flagBy?: Stamp;
  readonly ranges?: readonly { readonly id: PositionId; readonly length: number }[];
}

type ProbeChange = { readonly kind: "setFlag"; readonly id: PositionId; readonly value: boolean };

export const probeIsland = (id: PositionId, body: Doc, props: ProbeProps = {}): IslandRun => ({
  kind: "island",
  id,
  islandType: PROBE_TYPE,
  props: props as Readonly<Record<string, unknown>>,
  slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

const applyProbe = (island: IslandRun, change: unknown, clock: number): IslandRun => {
  const c = change as ProbeChange;
  const p = island.props as ProbeProps;
  if (c.kind === "setFlag") {
    const stamp = withClock(c.id, clock);
    if (p.flagBy !== undefined && stampCompare(stamp, p.flagBy) <= 0) return island;
    return { ...island, props: { ...p, flag: c.value, flagBy: stamp } };
  }
  return island;
};

const invertProbe = (island: IslandRun, alloc: Allocator): ProbeChange => {
  const freshId = alloc.alloc(1)[0]!;
  const p = island.props as ProbeProps;
  return { kind: "setFlag", id: freshId, value: p.flag ?? false };
};

const idsInProbeProps = (props: ProbeProps): PositionId[] => {
  const ids: PositionId[] = [];
  if (props.flagBy !== undefined) ids.push(props.flagBy);
  if (props.ranges !== undefined) {
    for (const r of [...props.ranges]) {
      ids.push(r.id);
      if (r.length > 1) ids.push({ peer: r.id.peer, counter: r.id.counter + r.length - 1 });
    }
  }
  return ids;
};

export const setFlag = (islandId: PositionId, id: PositionId, value: boolean, path?: Path): IslandChange => {
  const change: ProbeChange = { kind: "setFlag", id, value };
  return path && path.length ? { op: "island", islandId, change, path } : { op: "island", islandId, change };
};

const projectProbe = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island",
  id: island.id,
  islandType: island.islandType,
  props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

export const registerProbeIsland = (): void => {
  defineIslandModel(PROBE_TYPE, {
    applyChange: applyProbe,
    fieldTouches: { setFlag: ["flag", "flagBy"] },
    invertChange: (island, _c, alloc) => invertProbe(island, alloc),
    idsInChange: (c) => [(c as ProbeChange).id],
    idsInProps: (props) => idsInProbeProps(props as ProbeProps),
  });
  defineIslandProjection(PROBE_TYPE, {
    project: (island, projectSlot) => projectProbe(island, projectSlot),
    liveSlots: (island) => [{ slotId: BODY, slotDoc: bodyDoc(island) }],
    corrections: (): Repair[] => [],
  });
};
