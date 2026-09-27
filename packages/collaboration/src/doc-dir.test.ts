import { test } from "vitest";
import assert from "node:assert/strict";
import { deserialize, serialize, doc, marker, text, pid, materialize } from "@zettel/model";
import {
  loadDoc, loadOnto, docDigest,
  type TxnFile, type QuarantinedTxn, type LoadSkip, type SealedReplay, type Unsealer,
} from "./doc-dir.ts";
import { Client } from "./client-core.ts";
import { registerCommentIsland } from "@zettel/island-comment";

registerCommentIsland();

// THE SPLIT, STATED AS AN EQUATION (2026-09-26).
//
// `loadDoc` is now `deserialize` plus `loadOnto`, so that a reader already holding a document can
// apply a tail without paying for the deserialize again — 186ms on a 2955-transaction record.
// These tests pin the equation itself at the package level: everything a reader can OBSERVE about
// a load (the document, the quarantines, the skips) must be identical whichever door it came
// through. The sealed half of the claim — that the base decision and the per-file unsealer are
// ONE decision and must not be re-derived — is pinned in `loader-sealed.test.ts`, whose
// "can open every txn but not the base" test asserts `unsealTxn` is never called at all.

const seed = (): string => serialize(doc(
  marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "The quick brown fox"),
));

const validFiles = (): readonly TxnFile[] => {
  const c = new Client("julian", seed());
  c.insertText(materialize(c.doc).length, " jumps", "test", 1_785_000_200_001);
  const { handle } = c.comment(4, 9, "test", 1_785_000_200_002); // "quick"
  c.replyMarkdown(handle, "a valid reply", "test", 1_785_000_200_003);
  return c.files();
};

// The same hostile file `loader-quarantine.test.ts` uses: it parses cleanly and crashes `apply`,
// so it reaches the phase `loadOnto` owns rather than being refused before the split point.
const hostileNoLiveness: TxnFile = { name: "advisor.2.json", json: JSON.stringify({
  tv: 0, agent: "advisor", range: "2", seq: 1, meta: { agent: "advisor", origin: "delete" },
  ops: [{ op: "splice", deleteIds: [{ agent: "advisor", counter: 2 }] }],
}) };

const noop = (): void => {};

test("loadOnto over a deserialized base is loadDoc, document and quarantines alike", () => {
  const base = seed();
  const corpus = [...validFiles(), hostileNoLiveness];

  const viaDoc: QuarantinedTxn[] = [];
  const fromJson = loadDoc(base, corpus, (bad) => viaDoc.push(...bad), noop);

  const viaOnto: QuarantinedTxn[] = [];
  const fromDoc = loadOnto(deserialize(base), corpus, (bad) => viaOnto.push(...bad), noop);

  assert.equal(docDigest(fromDoc), docDigest(fromJson));
  // NON-VACUITY: if nothing quarantined, the two doors would agree by doing nothing.
  assert.equal(viaDoc.length, 1, "the hostile file must quarantine, or this test measures nothing");
  assert.deepStrictEqual(viaOnto, viaDoc);
});

test("loadOnto applies a tail onto a document a prefix already produced", () => {
  const base = seed();
  const corpus = validFiles();
  assert.ok(corpus.length >= 3, "the fixture must have enough files to split");

  const whole = loadDoc(base, corpus, noop, noop);

  // The files are already in the client's own causal order, so a slice is a legitimate prefix.
  const head = corpus.slice(0, 1);
  const tail = corpus.slice(1);
  const partial = loadDoc(base, head, noop, noop);
  assert.notEqual(docDigest(partial), docDigest(whole), "the prefix must be a real prefix");

  // THE WHOLE LOG CLASSIFIES, THE TAIL APPLIES. Handing `loadOnto` only the tail's own files to
  // classify would be the `dfc117a3` failure on a signed record; here the record is unsigned, so
  // the point is only that the tail lands on the document rather than on a fresh deserialize.
  assert.equal(docDigest(loadOnto(partial, tail, noop, noop)), docDigest(whole));
});

test("loadOnto reports skips through the same callback loadDoc does", () => {
  const base = seed();
  const corpus = validFiles();
  const viaDoc: LoadSkip[] = [];
  const viaOnto: LoadSkip[] = [];
  loadDoc(base, corpus, noop, (s) => viaDoc.push(...s));
  loadOnto(deserialize(base), corpus, noop, (s) => viaOnto.push(...s));
  assert.deepStrictEqual(viaOnto, viaDoc);
});

// THE PAIRING, PINNED BY THE COMPILER (fix round 1).
//
// `unseal` and `unsealOf` are not independent: on a sealed record whose base this reader cannot
// open, the base is an empty stand-in AND every tv:2 file must be reported sealed-to-others
// WITHOUT being attempted. When they were two optional parameters, supplying the first and
// forgetting the second type-checked, and `loadOnto` degraded to per-file quarantine inside
// `replay` instead of refusing whole-write. `SealedReplay` makes that state UNCONSTRUCTIBLE, so
// the pin is a type-level one and `scripts/typecheck-all.mjs` is what enforces it: if either
// error below ever stops happening, tsc fails the build with
// "Unused '@ts-expect-error' directive". There is no red-first runtime test to write here,
// because the invalid call is not a call that runs — it is a call that does not compile.
test("a seal cannot be constructed, or passed, without its unsealer", () => {
  const unseal = {} as Unsealer;

  // ARM 1 — the type itself.
  // @ts-expect-error -- `unsealOf` is required by `SealedReplay`; a seal cannot exist without it.
  const incomplete: SealedReplay = { unseal };
  assert.equal(incomplete.unsealOf, undefined, "the binding must stay live for the directive to be checked");

  // ARM 2 — the call site the finding actually named, which is the one a future caller writes.
  // The record here is unsigned, so `seal` is never consulted and this runs harmlessly; the
  // assertion is that it COMPILED only because of the directive.
  // @ts-expect-error -- same missing `unsealOf`, at `loadOnto`'s own parameter.
  const unchanged = loadOnto(deserialize(seed()), [], noop, noop, { unseal }, undefined);
  assert.equal(docDigest(unchanged), docDigest(deserialize(seed())));
});
