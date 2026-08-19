import type { PositionId } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import type { Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import type { MarkerRun, Run, TextRun, IslandRun, InlineObjectRun } from "./runs.js";
import type { Props, SlotId } from "./props.js";

export const text = (startId: PositionId, s: string, attrs: Attrs = EMPTY_ATTRS): TextRun =>
  ({ kind: "text", startId, text: s, attrs });

export const marker = (id: PositionId, markerType: string, attrs: Attrs = EMPTY_ATTRS, parent?: PositionId): MarkerRun =>
  parent === undefined ? { kind: "marker", id, markerType, attrs } : { kind: "marker", id, markerType, attrs, parent };

export const island = (id: PositionId, islandType: string, props: Props = EMPTY_ATTRS, slots: Readonly<Record<SlotId, Doc>> = {}): IslandRun =>
  ({ kind: "island", id, islandType, props, slots });

export const inlineObject = (id: PositionId, objectType: string, props: Props = EMPTY_ATTRS): InlineObjectRun =>
  ({ kind: "inline-object", id, objectType, props });

export const doc = (...runs: Run[]): Doc => ({ store: arrayStore(runs), markOps: [], unplaced: new Map() });
