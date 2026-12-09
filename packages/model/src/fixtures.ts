import type { PositionId } from "./ids.js";
import { EMPTY_ATTRS, type Attrs } from "./attrs.js";
import type { Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import type { MarkerRun, Run, TextRun, IslandRun, InlineObjectRun } from "./runs.js";
import type { Props, SlotId } from "./props.js";

/** A run of text `s`, its positions numbered on from `startId`, carrying `attrs`: what a paste's
 *  `build` returns for text, or a test writes into a document. */
export const text = (startId: PositionId, s: string, attrs: Attrs = EMPTY_ATTRS): TextRun =>
  ({ kind: "text", startId, text: s, attrs });

/** A block's marker: the position `id` that starts a block of type `markerType`, inside `parent`
 *  (the top level when undefined). The block's text is the text runs after it. */
export const marker = (id: PositionId, markerType: string, attrs: Attrs = EMPTY_ATTRS, parent?: PositionId): MarkerRun =>
  parent === undefined ? { kind: "marker", id, markerType, attrs } : { kind: "marker", id, markerType, attrs, parent };

/** An island of type `islandType` at position `id`, with `props` and a document per slot. A test
 *  writes one into a document; an island's paste builder returns one. */
export const island = (id: PositionId, islandType: string, props: Props = EMPTY_ATTRS, slots: Readonly<Record<SlotId, Doc>> = {}): IslandRun =>
  ({ kind: "island", id, islandType, props, slots });

/** An inline object of type `objectType` at position `id`, with `props`, for a test to write into
 *  a block's text. */
export const inlineObject = (id: PositionId, objectType: string, props: Props = EMPTY_ATTRS): InlineObjectRun =>
  ({ kind: "inline-object", id, objectType, props });

export const doc = (...runs: Run[]): Doc => ({ store: arrayStore(runs), markOps: [] });
