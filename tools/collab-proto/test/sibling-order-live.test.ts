import { test } from "node:test";
import assert from "node:assert/strict";
import { deserialize, materialize } from "@zettel/model";
import { Client } from "../src/client-core.ts";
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
// ROWS 2 and 3 (the editor leg) ARE GONE, per this header's own expected resolution: they
// pinned what the last unmigrated surface — tools/collab-proto/web/seam-demo.ts — still did
// (`MountHandle.applyExternal` folding peer files in raw arrival order). Row 74 removed that
// surface (2026-08-23), so the debt is paid and the rows expired with their subject. Being
// model-level simulations they would have stayed green forever; keeping green pins on a dead
// surface is exactly the settling-in ADR 023's ruling exists to prevent.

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
