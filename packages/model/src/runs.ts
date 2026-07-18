import type { PositionId } from "./ids.js";
import type { Attrs } from "./attrs.js";

export interface TextRun { readonly kind: "text"; readonly startId: PositionId; readonly text: string; readonly attrs: Attrs }
export interface MarkerRun { readonly kind: "marker"; readonly id: PositionId; readonly markerType: string; readonly attrs: Attrs; readonly parent?: PositionId }
export type Run = TextRun | MarkerRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);
