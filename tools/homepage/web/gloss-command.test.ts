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

test("buildGloss allocates slip.length ids for the body text run — no id collision with the gloss mark", () => {
  const alloc = createAllocator("cc/gloss");
  const agent = "cc/gloss";
  const slip = "a note"; // multi-char slip: exercises the under-allocation bug
  const { txn } = buildGloss(doc, agent, alloc, 5, 10, slip);
  const applied = apply(doc, txn);

  const island = [...applied.store.runs()].find((r) => r.kind === "island" && r.islandType === "gloss");
  assert.ok(island, "gloss island created in the full doc");
  const bodyDoc = island.slots["body"] as Doc;
  const bodyTextRun = [...bodyDoc.store.runs()].find((r) => r.kind === "text");
  assert.ok(bodyTextRun, "gloss body has a text run for the slip");
  assert.equal(bodyTextRun.text, slip);
  assert.equal(bodyTextRun.startId.agent, agent, "body text run minted by the gloss agent");

  // The run implicitly occupies startId.counter .. startId.counter + slip.length - 1
  // (one id per character). Every id minted or occupied by this txn — the island id, the
  // body marker id, the body text run's per-char ids, and the mark op id — must be distinct.
  const bodyMarkerRun = [...bodyDoc.store.runs()].find((r) => r.kind === "marker");
  assert.ok(bodyMarkerRun, "gloss body has a marker run");

  const occupied = new Set<string>();
  const claim = (agentId: string, counter: number, label: string) => {
    const key = `${agentId}:${counter}`;
    assert.ok(!occupied.has(key), `id collision at ${key} (${label})`);
    occupied.add(key);
  };
  claim(island.id.agent, island.id.counter, "island id");
  claim(bodyMarkerRun.id.agent, bodyMarkerRun.id.counter, "body marker id");
  for (let i = 0; i < slip.length; i++) {
    claim(bodyTextRun.startId.agent, bodyTextRun.startId.counter + i, `body text run char ${i}`);
  }
  const markOp = applied.markOps.find((m) => m.type === "gloss");
  assert.ok(markOp, "gloss mark op present");
  claim(markOp.id.agent, markOp.id.counter, "mark op id");
});
