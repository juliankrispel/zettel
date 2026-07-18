import type { PositionId } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import type { Doc } from "./doc.js";
import type { MarkerRun, Run, TextRun } from "./runs.js";

export const text = (startId: PositionId, s: string, attrs: Attrs = EMPTY_ATTRS): TextRun =>
  ({ kind: "text", startId, text: s, attrs });

export const marker = (id: PositionId, markerType: string, attrs: Attrs = EMPTY_ATTRS, parent?: PositionId): MarkerRun =>
  parent === undefined ? { kind: "marker", id, markerType, attrs } : { kind: "marker", id, markerType, attrs, parent };

export const doc = (...runs: Run[]): Doc => ({ runs, markOps: [] });
