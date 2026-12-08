import type { PositionId, Stamp } from "./ids.js";
import type { Attrs } from "./attrs.js";
import type { Props, SlotId } from "./props.js";
import type { Doc } from "./doc.js";

/** Text stored in the document: one position per UTF-16 unit of `text`, with ids that follow on
 *  from `startId`, all carrying `attrs`. */
export interface TextRun {
  readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs; readonly deleted?: boolean;
  /** `livenessId` is the LWW register identity for a run's liveness (deleted-or-not):
   *  the stamp of the highest-ranked delete/revive op (stampCompare: clock, then name) that
   *  last set this span's liveness. Absent ⇒ never contested ⇒ −∞ priority (so any delete/revive overrides it).
   *  Freshly-INSERTED atoms carry no livenessId (creation is not a liveness assertion). */
  readonly livenessId?: Stamp;
}
export interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId; readonly deleted?: boolean; readonly livenessId?: Stamp }
export interface IslandRun { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, Doc>>; readonly deleted?: boolean; readonly livenessId?: Stamp }
export interface InlineObjectRun { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props; readonly deleted?: boolean; readonly livenessId?: Stamp }
export type Run = TextRun | MarkerRun | IslandRun | InlineObjectRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);

export const liveLength = (r: Run): number => (r.deleted ? 0 : runLength(r));
