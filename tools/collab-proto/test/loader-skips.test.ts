import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize, doc, marker, text, island, pid, tx } from "@zettel/model";
import type { IslandChange } from "@zettel/model";
import { loadDoc, type TxnFile, type LoadSkip } from "../src/doc-dir.ts";
import { envelopeOf, txnToJson } from "../src/txn-io.ts";

// A type name registered nowhere in this repo: the record holds an island whose meaning this
// reader cannot interpret. That is a CAPABILITY GAP, not a corrupt file — the distinction this
// test exists to keep visible.
const UNREGISTERED = "no-such-island-type/v1";

const seed = (): string => serialize(doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "The quick brown fox"),
  island(pid("julian", 2), UNREGISTERED),
));

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 2), change: { kind: "setResolved", value: true } };

const files = (): readonly TxnFile[] => {
  const txn = tx({ origin: "user", agent: "julian" }, islandOp);
  return [{ name: "julian.10.json", json: txnToJson(envelopeOf(txn, "10", { seq: 1 })) }];
};

test("an op against an unregistered island type is skipped VISIBLY, not silently", () => {
  const seen: LoadSkip[][] = [];
  const d = loadDoc(seed(), files(), undefined, (s) => seen.push([...s]));
  // Prove the fixture: the record really does still hold that island after the load.
  assert.equal([...d.store.runs()].filter((r) => r.kind === "island").length, 1);
  assert.equal(seen.length, 1, "onSkips is called exactly once, after the whole replay");
  assert.deepEqual(seen[0], [
    { code: "unregistered-island-type", detail: UNREGISTERED, file: "julian.10.json" },
  ]);
});

test("a clean record calls onSkips not at all", () => {
  const clean = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hi")));
  let called = 0;
  loadDoc(clean, [], undefined, () => { called += 1; });
  assert.equal(called, 0);
});
