import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, deserialize, materialize } from "@zettel/model";
import { Client } from "../src/client-core.ts";
import { txnOf, txnFromJson } from "../src/txn-io.ts";
import { loadDoc, type TxnFile } from "../src/doc-dir.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

// A PIN ON A NAMED DEBT, not a defect report (ADR 023, Consequences — Scope).
//
// The rule under stress: when two seats insert at the SAME anchor concurrently, what
// decides which one lands first? The model has a documented answer and store-oracle.test.ts
// states it in its own header -- "the model's `apply` is NOT order-free to byte identity
// (two agents inserting at the same offset give AB vs BA), so a Store that integrated peers
// in ARRIVAL order would silently diverge from `loadDoc`". That is exactly why the Store
// exists: `Client.integrate` -> `store.applyExternal` re-derives the doc by CANONICAL
// replay, sorted (seq, agent, counter), so every replica folds the same history the same
// way regardless of who arrived first.
//
// This file drives that rule at the wire level, on three rows:
//
// ROW 1, the Store leg, is what newsprint uses today. It derives from the Store (ADR 023),
// so it converges: two replicas that integrate the same peer file land byte-identical on
// each other and on the `loadDoc` oracle. This row is expected to hold indefinitely.
//
// ROWS 2 and 3, the editor leg, are what the unmigrated surfaces -- tools/homepage/web/main.ts,
// tools/homepage/web/region-editors.ts, and tools/collab-proto/web/seam-demo.ts -- still do:
// `MountHandle.applyExternal` (packages/editor-core/src/txn-loop.ts's `doc = apply(doc, t)`)
// folds peer files in raw ARRIVAL ORDER, the precise rule the Store was built to avoid. Row 2
// shows the two screens diverging from each other; row 3 shows one replica's own screen
// diverging from its own reload (the on-screen fold and the canonical record disagree).
//
// EXPECTED RESOLUTION: homepage retires at Revision 4. When someone migrates or removes these
// callers, rows 2 and 3 go red -- that is the tripwire firing correctly, and the right response
// is to DELETE those rows (or the file), never to adjust an assertion to keep them green.

// Model-level mirror of the editor's integration path, same convention as
// packages/fuzz/src/collab-interleave.test.ts's `applyExternalSim`: txn-loop's applyExternal
// is `doc = apply(doc, t)` for each txn in the order handed to it, with no rebase and no
// re-sort against already-applied history. Arrival order in, arrival order applied.
const editorFold = (baseJson: string, arrival: readonly TxnFile[]): string => {
  let d = deserialize(baseJson);
  for (const f of arrival) d = apply(d, txnOf(txnFromJson(f.json)));
  return materialize(d);
};

// One coincident-anchor history: two seats type one character each at the SAME offset,
// both against the SAME starting doc -- neither has seen the other yet. This is co-typing
// in one word, not an exotic race.
const coincidentHistory = (): { baseJson: string; fileA: TxnFile; fileB: TxnFile } => {
  const baseJson = importMarkdown("# Shared\n\nhello");
  // An offset inside the body word, past the heading and the block markers -- located by
  // searching for the run rather than hardcoded, so a change to importMarkdown's block shape
  // fails loudly here instead of quietly sliding the test off the coincident anchor.
  const flat = materialize(deserialize(baseJson));
  const at = flat.indexOf("hello");
  assert.ok(at > 0, `expected the body word in ${JSON.stringify(flat)}`);
  const offset = at + 2; // "he|llo"

  const a = new Client("julian", baseJson);
  const b = new Client("advisor/cli", baseJson);
  // Both commit against their OWN doc, neither having seen the other -- true concurrency.
  const fileA = a.insertText(offset, "A", "test", 1_000_000);
  const fileB = b.insertText(offset, "B", "test", 1_000_000);
  return { baseJson, fileA, fileB };
};

// ROW 1 -- the Store leg holds. Both replicas integrate the peer file they did not write,
// and land byte-identical on each other AND on the loadDoc oracle. This is the rule working.
test("sibling order, Store leg: coincident-anchor concurrent inserts converge across replicas and match the loadDoc oracle", () => {
  const { baseJson, fileA, fileB } = coincidentHistory();

  const a = new Client("julian", baseJson, [fileA]);
  const b = new Client("advisor/cli", baseJson, [fileB]);
  a.integrate([fileB]);
  b.integrate([fileA]);

  assert.equal(a.digest(), b.digest(), "two replicas of the same history must agree");
  const oracle = loadDoc(baseJson, [fileA, fileB]);
  assert.equal(a.textContent(), materialize(oracle), "the Store must reproduce canonical replay");
  assert.equal(b.textContent(), materialize(oracle));
});

// ROW 2 -- THE FINDING. The editor leg does NOT hold. Each replica applied its own edit
// optimistically at commit time and then folded the peer's on arrival, so replica A's
// arrival order is [own, peer] and replica B's is the mirror. Those are the two orders the
// model is explicitly not order-free across, so the two SCREENS show different text.
test("sibling order, editor leg: the same history folded in ARRIVAL order gives the two replicas different text", () => {
  const { baseJson, fileA, fileB } = coincidentHistory();

  // A: its own insert landed locally first, then B's arrived over the wire. B: the mirror.
  const screenA = editorFold(baseJson, [fileA, fileB]);
  const screenB = editorFold(baseJson, [fileB, fileA]);

  assert.notEqual(
    screenA,
    screenB,
    "CHARACTERIZATION, not an aspiration: if this ever starts passing as equal, the editor " +
      "gained an order-independent fold and this whole finding is obsolete -- delete the row.",
  );
});

// ROW 3 -- why row 2 is a bug and not a curiosity. Within ONE replica the screen (editor
// fold) and the durable record (Store / canonical replay) disagree, so the text the user is
// looking at is not the text they get back when the page reloads. Nothing warns them.
test("sibling order: the on-screen fold and the canonical record disagree, so a reload silently changes the text", () => {
  const { baseJson, fileA, fileB } = coincidentHistory();

  const screenA = editorFold(baseJson, [fileA, fileB]); // what replica A is looking at
  const reloadA = materialize(loadDoc(baseJson, [fileA, fileB])); // what it gets on refresh

  assert.notEqual(
    screenA,
    reloadA,
    "CHARACTERIZATION: on-screen text vs reloaded text at a coincident anchor. Equal here " +
      "means the drift is gone -- delete this row.",
  );
});
