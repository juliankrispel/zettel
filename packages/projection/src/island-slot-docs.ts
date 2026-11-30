import type { Doc, IslandRun } from "@zettel/model";
import type { IslandNode } from "./tree.js";

// Not a field of the node: a projected tree is plain data that tests compare by value and two
// converged peers must agree on, and a document holds a mark log whose order differs between them.
const slotDocs = new WeakMap<IslandNode, Readonly<Record<string, Doc>>>();

/** Both readers' island builders: records the node they emit against the run's stored slots. */
export const recordSlotDocs = (node: IslandNode, run: IslandRun): IslandNode => {
  slotDocs.set(node, run.slots);
  return node;
};

/** The stored slot documents of a node a reader produced; undefined for a node built by hand. */
export const islandSlotDocs = (node: IslandNode): Readonly<Record<string, Doc>> | undefined => slotDocs.get(node);
