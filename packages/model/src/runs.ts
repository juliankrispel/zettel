import type { PositionId, Stamp } from "./ids.js";
import type { Attrs } from "./attrs.js";
import type { Props, SlotId } from "./props.js";
import type { Doc } from "./doc.js";

/** Text stored in the document: one position per UTF-16 unit of `text`, with ids that follow on
 *  from `startId`, all carrying `attrs`. */
export interface TextRun {
  /** Tells it from the other runs. */
  readonly kind: "text";
  /** The id of its first position; the next ones have the counters after it. */
  readonly startId: PositionId;
  /** Its text. */
  readonly text: string;
  /** Attributes kept with the run. The marks an editor reads are mark changes (`doc.markOps`),
   *  not these; a host building a run leaves them empty. */
  readonly attrs: Attrs;
  /** Set when the text is deleted: it keeps its place but is not live. */
  readonly deleted?: boolean;
  /** The stamp of the delete or revive that last set whether this text is deleted; absent when
   *  none has. A run a host builds leaves it out. */
  readonly livenessId?: Stamp;
}
/** A block's marker: the one position that starts a block, before its text. */
export interface MarkerRun {
  /** Tells it from the other runs. */
  readonly kind: "marker";
  /** The block's id. */
  readonly id: PositionId;
  /** The block's type, as its definition names it. */
  readonly markerType: string;
  /** Attributes kept with the marker. The block attributes an editor reads are mark changes over
   *  the marker, not these; a host building a marker leaves them empty. */
  readonly attrs: Attrs;
  /** The block it was made inside; the top level when absent. */
  readonly parent?: PositionId;
  /** Set when the marker is deleted: its text then belongs to the block before it. */
  readonly deleted?: boolean;
  /** As `TextRun.livenessId`. */
  readonly livenessId?: Stamp;
}
/** An island: one position holding a self-contained object (a table, a figure), with a document
 *  for each of its slots. */
export interface IslandRun {
  /** Tells it from the other runs. */
  readonly kind: "island";
  /** The island's id. */
  readonly id: PositionId;
  /** Its type, as its definition names it. */
  readonly islandType: string;
  /** The values it was made with. */
  readonly props: Props;
  /** A document per slot, by slot name. */
  readonly slots: Readonly<Record<SlotId, Doc>>;
  /** Set when the island is deleted. */
  readonly deleted?: boolean;
  /** As `TextRun.livenessId`. */
  readonly livenessId?: Stamp;
}
export interface InlineObjectRun { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props; readonly deleted?: boolean; readonly livenessId?: Stamp }
/** What a document stores, in order: text, block markers, islands and inline objects, told apart
 *  by `kind`. A paste's `build` returns runs; a splice inserts them. */
export type Run = TextRun | MarkerRun | IslandRun | InlineObjectRun;

export const runLength = (r: Run): number => (r.kind === "text" ? r.text.length : 1);

export const liveLength = (r: Run): number => (r.deleted ? 0 : runLength(r));
