import type { Doc, IslandRun } from "@zettel/model";
import type { IslandNode, ProjTree } from "./tree.js";

// Not a field of the node: a projected tree is plain data that tests compare by value and two
// converged peers must agree on, and a document holds a mark log whose order differs between them.
const slotDocs = new WeakMap<IslandNode, Readonly<Record<string, Doc>>>();

/** Both readers' island node: each stored slot projected, the run's slots recorded against it. */
export const islandNode = (run: IslandRun, attrs: Readonly<Record<string, unknown>>, projectSlot: (d: Doc) => ProjTree): IslandNode => {
  const slots = Object.fromEntries(Object.entries(run.slots).map(([slotId, slotDoc]) => [slotId, projectSlot(slotDoc)]));
  const node: IslandNode = { kind: "island", id: run.id, islandType: run.islandType, props: run.props, attrs, slots };
  slotDocs.set(node, run.slots);
  return node;
};

/** The stored slot documents of a node a reader produced; undefined for a node built by hand. */
export const islandSlotDocs = (node: IslandNode): Readonly<Record<string, Doc>> | undefined => slotDocs.get(node);
