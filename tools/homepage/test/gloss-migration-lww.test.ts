import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import {
  arrayStore, marker, text, serialize, deserialize, serializePositionId, resolveAnchor, anchorAt,
  retiredSet, isLiveClaim,
  type Doc, type Run, type MarkOp, type PositionId,
} from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { Client } from "../../collab-proto/src/client-core.ts";
import type { TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { migrateGlossToIsland } from "../scripts/migrate-gloss-to-island.ts";

// Task 7 follow-up: pins the LWW-atemporality defect confirmed in
// docs/mark-lww-atemporality-finding.md.
//
// migrate-gloss-to-island.ts retires a legacy string-valued gloss/xrefgloss mark by
// appending, in ONE txn, a `remove` + a new handle-valued `add` over the ORIGINAL's exact
// anchors. Its own header comment (lines 29-36) says this is correct because of
// APPEND/REPLAY ORDER — "the new add op is always the LAST entry for that (type, exact
// resolved range) in the final doc.markOps" — deliberately NOT id-order, because
// `cc/gloss-migrate` can never outrank `import/html` by agent-name pidCompare (ADR 012 §(c)).
//
// But packages/model/src/serialize.ts's `serialize()` sorts markOps by `pidCompare`
// ("canonical log order", serialize.ts:24) — and EVERY render path serializes first
// (tools/homepage/src/publish.ts:38 `renderHomepage(serialize(doc), chrome)`, and the web
// client likewise). record.ts's `marksInRange` dedups per `type|s|e` by taking the LAST op
// in doc.markOps — which, after a serialize/deserialize round-trip, is now pidCompare order,
// not append order. Since "import/html" > "cc/gloss-migrate" lexicographically, the
// ORIGINAL string-valued add (minted by import/html, the live record's real gloss-minting
// agent) sorts LAST and wins — reverting the migration at render time.
//
// Test A pins the invariant the migration script's own header comment claims holds
// (currently FALSE post-canonicalization — registered `{ todo: true }` so the suite stays
// green while the defect is open). Test B pins the actual mechanism (pidCompare reordering +
// last-one-wins dedup) so nobody can silently "fix" the symptom without this test noticing
// the underlying rule changed.

registerGlossIsland();

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const IMPORT = "import/html"; // the live record's real gloss-minting agent
const SLIP = "a slip of paper";

// ---- tmp doc dir helpers (mirrors gloss-migration.test.ts's seedDir/readAllTxns) ---------

const readAllTxns = (dir: string): TxnFile[] => {
  const txnsDir = join(dir, "txns");
  const out: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return out;
};

const writeTxnFile = (dir: string, file: TxnFile): void => {
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.json);
};

// Builds a fresh tmp doc dir: base.json = one paragraph ("abc") with a legacy string-valued
// gloss mark on "b", minted by `import/html` — faithful to the live record, where all 23
// gloss-family marks in base.json are import/html adds. No other txns; this test is about
// the migration's own remove+add pair vs. the original, not about interaction with other
// agents' anchors (gloss-migration.test.ts already covers that).
const seedDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-migration-lww-"));
  mkdirSync(join(dir, "txns"), { recursive: true });

  // global offsets: marker at 0, "abc" starts at 1 -> "a"=[1,2), "b"=[2,3), "c"=[3,4).
  const runs: Run[] = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [], unplaced: new Map() };
  const glossOp: MarkOp = {
    id: pid(IMPORT, 50), type: "gloss", action: "add",
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: SLIP,
  };
  const baseJson = serialize({ store: arrayStore(runs), markOps: [glossOp], unplaced: new Map() });
  writeFileSync(join(dir, "base.json"), baseJson);
  return dir;
};

const loadFromDir = (dir: string): Doc => {
  const baseJson = readFileSync(join(dir, "base.json"), "utf8");
  return loadDoc(baseJson, readAllTxns(dir));
};

const GLOSS_TYPES = new Set<string>(["gloss", "xrefgloss"]);

// Mirrors record.ts's marksInRange dedup: for each (type, resolved start, resolved end) key,
// the winner is whichever op appears LAST while iterating doc.markOps in its current
// (post-round-trip) array order — a key-form `remove` counts as a winner too (it just means
// "nothing renders there"), matching marksInRange's own map before it filters removes out.
//
// The retirement clause is IMPORTED, not re-modelled (ADR 019). This helper is a hand-written
// copy of a production rule, and when marksInRange gained retirement it went stale in exactly
// the way ADR 019 predicts for any reader that does not know the id-form: it kept resolving the
// retired original and this file's own gate stayed red after the migration was fixed. Modelling
// the ORDERING rule locally is the point of this file; modelling the LIVENESS rule locally was
// just a second reader waiting to disagree, so that half now calls the same function record.ts
// calls.
const lwwWinners = (doc: Doc): Map<string, MarkOp> => {
  const retired = retiredSet(doc.markOps);
  const winners = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue;
    if (!GLOSS_TYPES.has(op.type)) continue;
    const s = resolveAnchor(doc, op.start), e = resolveAnchor(doc, op.end);
    if (e <= s) continue;
    winners.set(`${op.type}|${s}|${e}`, op);
  }
  return winners;
};

test(
  "LWW invariant: after serialize/deserialize round-trip, every migrated gloss mark still resolves to its island handle",
  () => {
    const dir = seedDir();
    migrateGlossToIsland(dir);

    const doc = loadFromDir(dir);
    // precondition: the migration actually ran and minted a handle-valued add.
    const migratedAdd = doc.markOps.find((op) => op.type === "gloss" && op.id.agent === "cc/gloss-migrate" && op.action === "add");
    assert.ok(migratedAdd, "precondition: migration minted a handle-valued add");
    const handle = String(migratedAdd!.value);

    // The actual failure path: canonicalize via a serialize -> deserialize round-trip (this
    // is what every render path does before resolving marks), THEN determine the winner the
    // way marksInRange does (dedup over doc.markOps in array order, last one wins).
    const roundTripped = deserialize(serialize(doc));
    const winners = lwwWinners(roundTripped);

    for (const op of doc.markOps) {
      if (!GLOSS_TYPES.has(op.type)) continue;
      if (op.action !== "add") continue;
      if (op.id.agent !== "cc/gloss-migrate") continue; // only the migration's own adds are the invariant's subject
      const s = resolveAnchor(doc, op.start), e = resolveAnchor(doc, op.end);
      const winner = winners.get(`${op.type}|${s}|${e}`);
      assert.ok(winner, `a winner exists for ${op.type}|${s}|${e}`);
      assert.equal(
        winner!.value,
        handle,
        "the migration's handle-valued add must win LWW resolution post-round-trip, not the retired original",
      );
    }
  },
);

test("mechanism: serialize() reorders markOps into pidCompare order, and last-one-wins dedup then picks the pidCompare-max op", () => {
  // Build a doc in-memory whose markOps APPEND order deliberately differs from pidCompare
  // order: "import/html" is appended FIRST but pidCompare-sorts AFTER "cc/gloss-migrate"
  // (agent-name string comparison: 'c' < 'i'). Two ops share the exact same (type, s, e) key
  // so a dedup step must pick between them.
  const runs: Run[] = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [], unplaced: new Map() };
  const start = anchorAt(docNoMarks, 2, "before");
  const end = anchorAt(docNoMarks, 3, "after");

  const originalAdd: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: SLIP };
  const migrationRemove: MarkOp = { id: pid("cc/gloss-migrate", 0), type: "gloss", action: "remove", start, end };
  const migrationAdd: MarkOp = {
    id: pid("cc/gloss-migrate", 1), type: "gloss", action: "add", start, end,
    value: serializePositionId(pid("cc/gloss-migrate", 100)),
  };

  // APPEND order: original first, then the migration's remove+add — exactly the shape
  // buildMigration produces, and exactly the order the script's own comment relies on.
  const inMemory: Doc = { store: arrayStore(runs), markOps: [originalAdd, migrationRemove, migrationAdd], unplaced: new Map() };

  // Sanity: in APPEND order, the migration's add IS last — the script's claimed invariant
  // holds for the in-memory, never-serialized doc.
  assert.deepEqual(inMemory.markOps[inMemory.markOps.length - 1], migrationAdd);

  const roundTripped = deserialize(serialize(inMemory));

  // The mechanism: serialize() re-sorted markOps into pidCompare-ascending order. Since
  // "cc/gloss-migrate" < "import/html" lexicographically, both migration ops now sort BEFORE
  // the original — the original is last in the round-tripped array, not the migration's add.
  const agentsInOrder = roundTripped.markOps.map((op) => op.id.agent);
  const sorted = [...agentsInOrder].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(agentsInOrder, sorted, "markOps come back in pidCompare (agent-then-counter) ascending order");
  assert.equal(roundTripped.markOps[roundTripped.markOps.length - 1]!.id.agent, IMPORT, "the pidCompare-max op is now import/html's, not the migration's");

  // Consequently, last-one-wins dedup over the round-tripped array (marksInRange's own rule)
  // selects the ORIGINAL string-valued add for this (type, s, e) key, not the migration's.
  const s = resolveAnchor(roundTripped, start), e = resolveAnchor(roundTripped, end);
  const winners = lwwWinners(roundTripped);
  const winner = winners.get(`gloss|${s}|${e}`);
  assert.ok(winner);
  assert.equal(winner!.id.agent, IMPORT);
  assert.equal(winner!.value, SLIP, "the pidCompare-max (last) op wins — the original slip string, not the handle");
});
