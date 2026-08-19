import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, apply, createAllocator, parsePositionId, type Doc } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { readGlosses } from "@zettel/marginalia";
import { buildGloss, buildRetractGloss, buildEditGlossBody } from "./gloss-command.ts";
registerGlossIsland();
const doc: Doc = { store: arrayStore([marker({agent:"r",counter:0},"para"), text({agent:"r",counter:1},"the quick fox")]), markOps: [], unplaced: new Map() };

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

test("buildRetractGloss tombstones the island, drops it from readGlosses, and removes its anchor mark", () => {
  const alloc = createAllocator("cc/gloss");
  const agent = "cc/gloss";
  const { txn, handle } = buildGloss(doc, agent, alloc, 5, 10, "a note");
  const afterAdd = apply(doc, txn);
  const addOp = afterAdd.markOps.find((m) => m.type === "gloss" && m.action === "add" && m.value === handle);
  assert.ok(addOp, "gloss anchor mark present after buildGloss");
  assert.ok(readGlosses(afterAdd).some((g) => g.handle === handle), "gloss visible before retract");

  // Same alloc/agent continues the counter — mirrors real usage (a retractor mints fresh
  // ids off the same ledger it read the doc from).
  const retracted = apply(afterAdd, buildRetractGloss(afterAdd, agent, alloc, handle));

  assert.equal(readGlosses(retracted).some((g) => g.handle === handle), false, "retracted gloss absent from default readGlosses");
  const shown = readGlosses(retracted, { showDeleted: true }).find((g) => g.handle === handle);
  assert.ok(shown, "gloss island still present (tombstoned) under showDeleted");
  assert.equal(shown!.deleted, true, "gloss island is tombstoned");
  assert.equal(shown!.deletedBy, agent, "tombstone attributed to the retracting agent");

  // The mark removal itself (necessary for record.ts's marksInRange, which does not skip
  // deleted islands — readGlosses' anchor==null above is explained by island deletion alone,
  // not proof the mark was removed, so assert the remove op directly).
  const removeOp = retracted.markOps.find((m) => m.action === "remove" && m.type === "gloss");
  assert.ok(removeOp, "a remove op for the gloss anchor mark was appended");
  assert.deepEqual(removeOp!.start, addOp!.start, "remove op reuses the add op's exact start anchor");
  assert.deepEqual(removeOp!.end, addOp!.end, "remove op reuses the add op's exact end anchor");
});

test("buildEditGlossBody round-trips: build a gloss with slip \"old\", edit to \"new\", bodyText reflects the edit", () => {
  const alloc = createAllocator("cc/gloss");
  const agent = "cc/gloss";
  const { txn, handle } = buildGloss(doc, agent, alloc, 5, 10, "old");
  const afterAdd = apply(doc, txn);
  assert.equal(readGlosses(afterAdd).find((g) => g.handle === handle)?.bodyText, "old");

  const editTxn = buildEditGlossBody(afterAdd, agent, alloc, handle, "new");
  // The splice op must be path-scoped to the island's body slot (Task 2.4's binding
  // requirement) -- never a bare, unpathed op against the full doc.
  const splice = editTxn.ops.find((o) => o.op === "splice");
  assert.ok(splice, "an edit txn splice op is present");
  assert.equal(splice!.path?.length, 1, "one path step (the island's body slot)");
  assert.equal(splice!.path?.[0]?.slotId, "body", "path step targets the body slot");
  assert.deepEqual(splice!.path?.[0]?.islandId, parsePositionId(handle), "path step names the gloss island");

  const afterEdit = apply(afterAdd, editTxn);
  assert.equal(readGlosses(afterEdit).find((g) => g.handle === handle)?.bodyText, "new", "bodyText reflects the edit");
});

test("buildEditGlossBody handles empty <-> non-empty bodies", () => {
  const alloc = createAllocator("cc/gloss");
  const agent = "cc/gloss";
  const { txn, handle } = buildGloss(doc, agent, alloc, 5, 10, ""); // empty slip: no text run at all
  const afterAdd = apply(doc, txn);
  assert.equal(readGlosses(afterAdd).find((g) => g.handle === handle)?.bodyText, "");

  const afterEdit = apply(afterAdd, buildEditGlossBody(afterAdd, agent, alloc, handle, "filled in"));
  assert.equal(readGlosses(afterEdit).find((g) => g.handle === handle)?.bodyText, "filled in");

  const afterClear = apply(afterEdit, buildEditGlossBody(afterEdit, agent, alloc, handle, ""));
  assert.equal(readGlosses(afterClear).find((g) => g.handle === handle)?.bodyText, "", "editing back to empty clears the body text");
});
