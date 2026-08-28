import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize, doc, marker, text, pid, materialize } from "@zettel/model";
import { loadDoc, docDigest, type TxnFile, type QuarantinedTxn } from "../src/doc-dir.ts";
import { Client } from "../src/client-core.ts";
import { registerCommentIsland } from "@zettel/island-comment";

registerCommentIsland();

// TASK 2 GATE (homepage-record-followups.md "Loader resilience" / agent-presence.md §7.4). A record
// must not be hostage to its worst letter. One hand-forged txn missing `livenessId` once crashed
// `loadDoc` for every client — a bad file bricked every reader. `loadDoc` must instead QUARANTINE any
// txn it cannot parse or apply: skip it, surface a warning that NAMES the file, and load the doc from
// everything valid. Quarantine is deterministic (same bad files skipped on every replica), so the
// loaded doc stays convergent.

const seed = (): string => serialize(doc(
  marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "The quick brown fox"),
));

// A corpus of genuinely valid txn files, authored through the real client.
const validFiles = (): readonly TxnFile[] => {
  const c = new Client("julian", seed());
  c.insertText(materialize(c.doc).length, " jumps", "test", 1_785_000_200_001);
  const { handle } = c.comment(4, 9, "test", 1_785_000_200_002); // "quick"
  c.replyMarkdown(handle, "a valid reply", "test", 1_785_000_200_003);
  return c.files();
};

// Three files no reader should choke on:
// 1. unparseable bytes (not JSON at all);
const malformedJson: TxnFile = { name: "advisor.0.json", json: "{ this is not valid json," };
// 2. valid JSON but a structurally invalid envelope (missing the required `ops` array);
const missingOps: TxnFile = { name: "advisor.1.json", json: JSON.stringify({ tv: 0, agent: "advisor", range: "1", seq: 1, meta: { agent: "advisor" } }) };
// 3. a deliberately HOSTILE envelope that parses cleanly but crashes `apply`: a delete-splice with no
//    `livenessId` — the exact hand-forgery from the live incident (spliceRuns throws on it).
const hostileNoLiveness: TxnFile = { name: "advisor.2.json", json: JSON.stringify({
  tv: 0, agent: "advisor", range: "2", seq: 1, meta: { agent: "advisor", origin: "delete" },
  ops: [{ op: "splice", deleteIds: [{ agent: "advisor", counter: 2 }] }],
}) };

test("loadDoc quarantines an unparseable, an invalid-envelope, and a hostile txn — doc still loads", () => {
  const valid = validFiles();
  const q: QuarantinedTxn[] = [];
  const corpus = [valid[0]!, malformedJson, valid[1]!, missingOps, hostileNoLiveness, ...valid.slice(2)];

  // The whole point: this MUST NOT throw.
  const loaded = loadDoc(seed(), corpus, (bad) => q.push(...bad));

  // Every valid txn applied — identical bytes to loading ONLY the valid files (clean skip).
  assert.equal(docDigest(loaded), docDigest(loadDoc(seed(), valid)), "quarantine changed the valid-subset result");
  assert.ok(materialize(loaded).includes("jumps"), "a valid edit is missing from the loaded doc");

  // Exactly the three bad files were quarantined, each NAMED, and no valid file was.
  const names = q.map((x) => x.name).sort();
  assert.deepEqual(names, ["advisor.0.json", "advisor.1.json", "advisor.2.json"], "wrong set of quarantined files");
  for (const x of q) assert.ok(x.reason && x.reason.length > 0, `quarantine entry for ${x.name} has no reason`);
  const validNames = new Set(valid.map((f) => f.name));
  assert.ok(!q.some((x) => validNames.has(x.name)), "a valid file was quarantined");
});

test("loadDoc defaults to surfacing a console.warn naming the quarantined files (no callback)", () => {
  const orig = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  try {
    const loaded = loadDoc(seed(), [malformedJson, hostileNoLiveness]);
    assert.ok(materialize(loaded).length > 0, "doc failed to load");
  } finally {
    console.warn = orig;
  }
  const blob = warnings.join("\n");
  assert.ok(warnings.length > 0, "no warning was surfaced by default");
  assert.ok(blob.includes("advisor.0.json") && blob.includes("advisor.2.json"), "default warning did not name the quarantined files");
});

test("a record of ONLY bad files loads as the bare base (never throws, all quarantined)", () => {
  const q: QuarantinedTxn[] = [];
  const loaded = loadDoc(seed(), [malformedJson, missingOps, hostileNoLiveness], (bad) => q.push(...bad));
  assert.equal(docDigest(loaded), docDigest(loadDoc(seed(), [])), "all-bad record did not fall back to the base doc");
  assert.equal(q.length, 3, "not every bad file was quarantined");
});

test("a clean record triggers NO quarantine callback", () => {
  let called = false;
  const valid = validFiles();
  const loaded = loadDoc(seed(), valid, () => { called = true; });
  assert.equal(called, false, "quarantine callback fired on a clean record");
  assert.equal(docDigest(loaded), docDigest(loadDoc(seed(), valid)), "clean record differs with vs without callback");
});
