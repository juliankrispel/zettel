import { test } from "vitest";
import assert from "node:assert/strict";
import { serialize, doc, marker, text, island, pid, tx } from "@zettel/model";
import type { IslandChange, Splice, Skip } from "@zettel/model";
import { loadDoc, type TxnFile, type LoadSkip, type QuarantinedTxn } from "./doc-dir.ts";
import { envelopeOf, txnToJson } from "./txn-io.ts";
import { Client } from "./client-core.ts";

// A type name registered nowhere in this repo: the record holds an island whose meaning this
// reader cannot interpret. That is a CAPABILITY GAP, not a corrupt file — the distinction this
// test exists to keep visible.
// The island needs its own id: the preceding text already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const seed = (): string => serialize(doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "The quick brown fox"),
  island(pid("julian", 20), UNREGISTERED),
));

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 20), change: { kind: "setResolved", value: true } };

const files = (): readonly TxnFile[] => {
  const txn = tx({ origin: "user", agent: "julian" }, islandOp);
  return [{ name: "julian.10.json", json: txnToJson(envelopeOf(txn, "10", "test", { seq: 1 })) }];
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

// A skip is a per-OP event reported as a side effect of a per-op `reduce` fold (`apply`'s onSkip
// fires mid-transaction, before the transaction as a whole is known to succeed). A transaction
// that skips one op and then THROWS on a later op never took effect at all — `apply` never
// returns, `loadDoc` catches the throw and quarantines the whole file. If the skip from the
// earlier op had already been merged into the record-wide skip list before the throw was known,
// the file would be reported TWICE — once (correctly) as quarantined/rejected, once (falsely) as
// a "local capability gap" for an op that never actually ran. That second report is exactly the
// silent-adjacent lie this slice exists to prevent: a skip must describe something that happened,
// and nothing happened here. `loadDoc` must buffer a transaction's skips separately and only
// merge them into the record-wide list once that transaction's `apply` call RETURNS.
const skipThenThrow = (): readonly TxnFile[] => {
  // No `livenessId` on a non-empty `deleteIds` — `spliceRuns` throws
  // ("livenessId is required when deleteIds or reviveIds is non-empty"), the same shape as
  // loader-quarantine.test.ts's hostile fixture.
  const throwingSplice: Splice = { op: "splice", deleteIds: [pid("julian", 1)] };
  const txn = tx({ origin: "user", agent: "julian" }, islandOp, throwingSplice);
  return [{ name: "julian.11.json", json: txnToJson(envelopeOf(txn, "11", "test", { seq: 2 })) }];
};

test("a transaction with a skip-triggering op FOLLOWED BY a throwing op is quarantined whole — no phantom skip for an op that never took effect", () => {
  const bad: QuarantinedTxn[] = [];
  let skipCalls = 0;
  const d = loadDoc(seed(), skipThenThrow(), (q) => bad.push(...q), () => { skipCalls += 1; });

  // Prove the fixture: the transaction really does contain a skip-triggering op FOLLOWED BY a
  // throwing op, in that order — otherwise this test would pass for free against a txn that only
  // throws (never reaching the skip-triggering op at all) or only skips (never throwing).
  const parsedTxn = tx({ origin: "user", agent: "julian" }, islandOp,
    { op: "splice", deleteIds: [pid("julian", 1)] } as Splice);
  assert.equal(parsedTxn.ops.length, 2, "fixture must carry exactly two ops");
  assert.equal(parsedTxn.ops[0]!.op, "island", "the first op must be the skip-triggering one");
  assert.equal(parsedTxn.ops[1]!.op, "splice", "the second op must be the throwing one");

  // The file is quarantined — the complete and only account of what happened to it.
  assert.equal(bad.length, 1, "the file must be quarantined (the transaction never applied)");
  assert.equal(bad[0]!.name, "julian.11.json");

  // No phantom skip: the island op's skip never happened as far as the record is concerned,
  // because the transaction carrying it never took effect.
  assert.equal(skipCalls, 0, "onSkips must not be called: the skipped op was part of a rejected transaction");

  // The doc did not change (the island is still unresolved / untouched) — the whole transaction
  // was rejected, not partially applied.
  assert.equal([...d.store.runs()].filter((r) => r.kind === "island").length, 1);
});

test("a clean record with real, successfully-applied ops calls onSkips not at all", () => {
  const clean = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hi")));
  const insert: Splice = {
    op: "splice",
    deleteIds: [],
    insert: { after: pid("julian", 1), content: [text(pid("julian", 20), "!")] },
  };
  const txn = tx({ origin: "user", agent: "julian" }, insert);
  const goodFiles: readonly TxnFile[] = [{ name: "julian.1.json", json: txnToJson(envelopeOf(txn, "1", "test", { seq: 1 })) }];

  let called = 0;
  const d = loadDoc(clean, goodFiles, undefined, () => { called += 1; });
  // Prove the fixture: the op really did apply (the record is not silently a no-op).
  assert.ok(serialize(d).includes("!"), "the real edit must have taken effect");
  assert.equal(called, 0);
});

// THE ENGINE DIFFERENTIAL (spec §7 gate 4). This repo replays a record two ways, and they are
// already pinned equal on ORDER (store.ts's compareOrder is "IDENTICAL to doc-dir.ts's orderKey,
// by contract"). Their skip reporting inherits that obligation: the same record must produce the
// same skips through either engine, or a defect is visible to CLI readers and invisible to
// browser readers — which is how this family stayed hidden in the first place.
test("loadDoc and Store report the SAME skips for the same record", () => {
  const loaderSkips: Skip[] = [];
  loadDoc(seed(), files(), undefined, (s) => loaderSkips.push(...s.map(({ file: _f, ...rest }) => rest)));

  const storeSkips: Skip[] = [];
  const client = new Client("obs", seed(), files(), (s) => storeSkips.push(s));
  void client.doc; // force the lazy replay

  assert.deepEqual(storeSkips, loaderSkips);
  assert.equal(loaderSkips.length, 1); // prove the fixture: a differential over two empty arrays proves nothing
});
