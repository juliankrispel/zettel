import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, serialize, serializePositionId, anchorAt, deserialize, type Doc } from "@zettel/model";
import { registerGlossIsland, glossIsland } from "@zettel/island-gloss";
import { jsonToBlocks, renderInline, blocksToJson } from "../src/record.ts";
import { extractInline } from "../src/inline.ts";

registerGlossIsland();
const pid = (a: string, c: number) => ({ agent: a, counter: c });

test("gloss island slip text (with entities) resolves into data-g via the handle mark", () => {
  const islandId = pid("cc", 100);
  const handle = serializePositionId(islandId);
  const slip = "it's <b> & “quoted”"; // exercises ' < & and a unicode quote
  const body: Doc = { store: arrayStore([
    { kind: "marker", id: pid("cc", 101), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 102), text: slip, attrs: {} },
  ]), markOps: [], unplaced: new Map() };

  // a para block "abc", a gloss mark over "b" whose value = the island handle, then the gloss island
  const runs = [
    { kind: "marker", id: pid("import/html", 0), markerType: "para", attrs: { holeKey: 0 } },
    { kind: "text", startId: pid("import/html", 1), text: "abc", attrs: {} },
    glossIsland(islandId, body, "gloss"),
  ];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [], unplaced: new Map() };
  const markOp = { id: pid("import/html", 50), type: "gloss", action: "add",
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: handle };
  const json = serialize({ store: arrayStore(runs), markOps: [markOp] });

  const blocks = jsonToBlocks(json);
  const para = blocks.find((b) => b.role === "para")!;
  const html = renderInline(para.inline);
  assert.match(html, /data-g="it&#39;s &lt;b&gt; &amp; “quoted”"/);
});

test("gloss island slip text excludes tombstoned runs", () => {
  const islandId = pid("cc", 200);
  const handle = serializePositionId(islandId);
  const body: Doc = { store: arrayStore([
    { kind: "marker", id: pid("cc", 201), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 202), text: "live text", attrs: {} },
    { kind: "text", startId: pid("cc", 203), text: "dead text", attrs: {}, deleted: true },
  ]), markOps: [], unplaced: new Map() };

  const runs = [
    { kind: "marker", id: pid("import/html", 0), markerType: "para", attrs: { holeKey: 0 } },
    { kind: "text", startId: pid("import/html", 1), text: "abc", attrs: {} },
    glossIsland(islandId, body, "gloss"),
  ];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [], unplaced: new Map() };
  const markOp = { id: pid("import/html", 50), type: "gloss", action: "add",
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: handle };
  const json = serialize({ store: arrayStore(runs), markOps: [markOp] });

  const blocks = jsonToBlocks(json);
  const para = blocks.find((b) => b.role === "para")!;
  const html = renderInline(para.inline);
  assert.match(html, /data-g="live text"/);
  assert.doesNotMatch(html, /dead text/);
});

test("build: a gloss mark becomes an island + handle, round-tripping data-g", () => {
  const html = `a<span class="gloss" data-g="slip &amp; text">b</span>c`;
  const inline = extractInline(html);
  const json = blocksToJson([{ role: "para", attrs: { holeKey: 0 }, inline }]);
  // one gloss island now exists in the store (import `deserialize` from @zettel/model)
  const islands = [...deserialize(json).store.runs()].filter((r) => r.kind === "island" && r.islandType === "gloss");
  assert.equal(islands.length, 1);
  // round-trip: rendering the rebuilt record reproduces the original inner HTML
  const blocks = jsonToBlocks(json);
  assert.equal(renderInline(blocks[0]!.inline), html);
});

test("build: xref gloss preserves its variant class", () => {
  const html = `<span class="xref gloss" data-g="x">y</span>`;
  const json = blocksToJson([{ role: "para", attrs: { holeKey: 0 }, inline: extractInline(html) }]);
  assert.equal(renderInline(jsonToBlocks(json)[0]!.inline), html);
});
