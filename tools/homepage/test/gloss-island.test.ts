import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, serialize, serializePositionId, anchorAt, type Doc } from "@zettel/model";
import { registerGlossIsland, glossIsland } from "@zettel/island-gloss";
import { jsonToBlocks, renderInline } from "../src/record.ts";

registerGlossIsland();
const pid = (a: string, c: number) => ({ agent: a, counter: c });

test("gloss island slip text (with entities) resolves into data-g via the handle mark", () => {
  const islandId = pid("cc", 100);
  const handle = serializePositionId(islandId);
  const slip = "it's <b> & “quoted”"; // exercises ' < & and a unicode quote
  const body: Doc = { store: arrayStore([
    { kind: "marker", id: pid("cc", 101), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 102), text: slip, attrs: {} },
  ]), markOps: [] };

  // a para block "abc", a gloss mark over "b" whose value = the island handle, then the gloss island
  const runs = [
    { kind: "marker", id: pid("import/html", 0), markerType: "para", attrs: { holeKey: 0 } },
    { kind: "text", startId: pid("import/html", 1), text: "abc", attrs: {} },
    glossIsland(islandId, body, "gloss"),
  ];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [] };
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
  ]), markOps: [] };

  const runs = [
    { kind: "marker", id: pid("import/html", 0), markerType: "para", attrs: { holeKey: 0 } },
    { kind: "text", startId: pid("import/html", 1), text: "abc", attrs: {} },
    glossIsland(islandId, body, "gloss"),
  ];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [] };
  const markOp = { id: pid("import/html", 50), type: "gloss", action: "add",
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: handle };
  const json = serialize({ store: arrayStore(runs), markOps: [markOp] });

  const blocks = jsonToBlocks(json);
  const para = blocks.find((b) => b.role === "para")!;
  const html = renderInline(para.inline);
  assert.match(html, /data-g="live text"/);
  assert.doesNotMatch(html, /dead text/);
});
