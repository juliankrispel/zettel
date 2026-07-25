import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, apply, createAllocator, type Doc } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { buildGloss } from "./gloss-command.ts";
registerGlossIsland();
const doc: Doc = { store: arrayStore([marker({agent:"r",counter:0},"para"), text({agent:"r",counter:1},"the quick fox")]), markOps: [] };

test("buildGloss produces ONE txn: island-first, then a handle-valued gloss mark over the range", () => {
  const alloc = createAllocator("cc/gloss");
  const { txn, handle } = buildGloss(doc, "cc/gloss", alloc, 5, 10, "a note");
  const ops = txn.ops;
  const spliceIdx = ops.findIndex((o) => o.op === "splice");
  const markIdx = ops.findIndex((o) => o.op === "mark");
  assert.ok(spliceIdx >= 0 && markIdx > spliceIdx, "island spliced before the mark");
  const applied = apply(doc, txn);
  const island = [...applied.store.runs()].find((r) => r.kind === "island" && r.islandType === "gloss");
  assert.ok(island, "gloss island created in the full doc");
  const markOp = applied.markOps.find((m) => m.type === "gloss" && m.value === handle);
  assert.ok(markOp, "gloss mark valued with the island handle");
});
