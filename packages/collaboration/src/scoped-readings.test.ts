import { createStore } from "@zettel/editor-core";
import { bodyReadings, blockReading, computeBodyReadings } from "../../../tools/zettel-cli/src/reading.ts";
import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  deserialize, readingOf, recomputeIndex, debugMemoStateForTest,
  materialize, materializeRange, type Doc,
} from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { txnFromJson } from "./txn-io.ts";

registerCommentIsland();

// Fresh identities bypass BOTH memo layers without serializing: serialization canonicalizes
// mark order, which would change the input to the very fold this test is meant to compare.
const cold = (doc: Doc): Doc => ({ ...doc, store: { ...doc.store } });

test("every scoped reading equals its fresh fold after every transaction in margin", () => {
  const dir = new URL("../../../docs/margin.zettel/", import.meta.url);
  const base = readFileSync(new URL("base.json", dir), "utf8");
  const files = readdirSync(new URL("txns/", dir), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".json"))
    .map(name => ({ name, json: readFileSync(new URL(`txns/${name}`, dir), "utf8") }));
  const ordered = files.map(file => ({ ...file, env: txnFromJson(file.json) }))
    .sort((a, b) => a.env.seq - b.env.seq || (a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1 : 0)
      || Number(a.env.range.split("-")[0]) - Number(b.env.range.split("-")[0]));
  let doc = deserialize(base);
  const store = createStore(doc, { agent: "gate/scoped-readings" });
  let blockComparisons = 0;
  let threadComparisons = 0;
  let bodyComparisons = 0;
  for (const { name, env } of ordered) {
    store.applyExternal([{ txn: { ops: env.ops, meta: env.meta },
      order: { seq: env.seq, agent: env.agent, counter: Number(env.range.split("-")[0]) },
      consumed: Number(env.range.split("-").at(-1)),
    }]);
    doc = store.getDoc();
    const fresh = cold(doc);
    for (const showDeleted of [false, true]) {
      expect(readThreads(doc, { showDeleted }), name).toEqual(readThreads(fresh, { showDeleted }));
      threadComparisons++;
    }
    const body = bodyReadings(doc);
    bodyComparisons += body.length;
    expect(body, name).toEqual(computeBodyReadings(fresh));
    for (const row of body) expect(blockReading(doc, row.handle), name).toEqual(row);
    const reading = readingOf(doc), oracle = readingOf(fresh);
    expect(debugMemoStateForTest(doc), name).toEqual(recomputeIndex(doc));
    expect(reading.topLevelIslands(), name).toEqual(oracle.topLevelIslands());
    for (const run of doc.store.runs()) {
      if (run.kind !== "marker") continue;
      expect(reading.blockSpan(run.id), name).toEqual(oracle.blockSpan(run.id));
      expect(reading.blockInfo(run.id), name).toEqual(oracle.blockInfo(run.id));
      expect(reading.hasChildren(run.id), name).toBe(oracle.hasChildren(run.id));
      const offset = doc.store.offsetOf(run.id)!;
      for (const at of [offset, offset + 1]) {
        expect(reading.blockAt(at), name).toEqual(oracle.blockAt(at));
        expect(reading.blockSpanAt(at), name).toEqual(oracle.blockSpanAt(at));
      }
      blockComparisons++;
    }
    const text = materialize(doc);
    for (const [from, to] of [[0, text.length], [1, 7], [text.length - 3, text.length]]) {
      expect(materializeRange(doc, Math.max(0, from!), to!), name).toBe(text.slice(Math.max(0, from!), to));
    }
  }
  const digest = createHash("sha256").update(base);
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) digest.update(file.name).update(file.json);
  console.log(`scoped equivalence: transactions=${ordered.length}; thread variants=${threadComparisons}; blocks=${blockComparisons}; body rows=${bodyComparisons}; sha256=${digest.digest("hex")}`);
  expect(ordered.length).toBeGreaterThan(400);
});
