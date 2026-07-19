import type { PositionId } from "./ids.js";
import type { Attrs } from "./attrs.js";
import type { Props, SlotId } from "./props.js";
import type { Doc } from "./doc.js";

export interface TextRun { readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs; readonly deleted?: boolean }
export interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId; readonly deleted?: boolean }
export interface IslandRun { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, Doc>>; readonly deleted?: boolean }
export interface InlineObjectRun { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props; readonly deleted?: boolean }
export type Run = TextRun | MarkerRun | IslandRun | InlineObjectRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);

export const liveLength = (r: Run): number => (r.deleted ? 0 : runLength(r));
