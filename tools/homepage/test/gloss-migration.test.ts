import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import {
  arrayStore, marker, text, serialize, serializePositionId, anchorAt,
  type Doc, type Run, type PositionId,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { readThreads, type Thread } from "@zettel/marginalia";
import { jsonToBlocks, renderInline } from "../src/record.ts";
import { migrateGlossToIsland } from "../scripts/migrate-gloss-to-island.ts";

// Task 7: the migration converts every OLD string-valued gloss/xrefgloss mark op into a
// `gloss` model island + a handle mark, as ONE append-only txn file. These tests build a
// small doc dir shaped like the live homepage record (an import/html-authored block with a
// legacy string-valued gloss mark, plus a pre-existing comment thread anchored elsewhere),
// run the migration in-process, and check the three things that must hold for it to be safe
// to run against the real record: the projected reading never moves, the mark really is
// retired in favor of an island+handle, and content anchored by another agent (a comment
// thread) is completely undisturbed.

registerCommentIsland();
registerGlossIsland();

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const IMPORT = "import/html";
const SLIP = "a slip of paper"; // the legacy inline gloss's slip text

// ---- tmp doc dir helpers (mirrors tools/zettel-cli/src/index.ts's readDir/writeTxn) ------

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
// gloss mark on "b", plus one txn (agent "julian") filing a comment thread over "c" — a
// second agent's anchor that must survive the migration completely untouched.
const seedDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "gloss-migration-"));
  mkdirSync(join(dir, "txns"), { recursive: true });

  // global offsets: the marker occupies offset 0, so the text run "abc" starts at offset 1 —
  // "a"=[1,2), "b"=[2,3), "c"=[3,4). The gloss is on "b"; the comment (below) is on "c".
  const runs: Run[] = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [], unplaced: new Map() };
  const glossOp = {
    id: pid(IMPORT, 50), type: "gloss", action: "add" as const,
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: SLIP,
  };
  const baseJson = serialize({ store: arrayStore(runs), markOps: [glossOp], unplaced: new Map() });
  writeFileSync(join(dir, "base.json"), baseJson);

  const julian = new Client("julian", baseJson);
  const { file } = julian.comment(3, 4, "test", 1_700_000_000_000); // comments on "c" — disjoint from the gloss span
  writeTxnFile(dir, file);

  return dir;
};

const loadFromDir = (dir: string): Doc => {
  const baseJson = readFileSync(join(dir, "base.json"), "utf8");
  return loadDoc(baseJson, readAllTxns(dir));
};

const readingOf = (doc: Doc): { text: string; html: string }[] =>
  jsonToBlocks(serialize(doc)).map((b) => ({ text: b.inline.text, html: renderInline(b.inline) }));

test("migrateGlossToIsland: projected reading is byte-identical before and after", () => {
  const dir = seedDir();
  const before = readingOf(loadFromDir(dir));

  migrateGlossToIsland(dir);

  const after = readingOf(loadFromDir(dir));
  assert.deepEqual(after, before);
  // sanity: the gloss actually rendered as a span both times (not an accidental no-op)
  assert.match(before[0]!.html, /<span class="gloss" data-g="a slip of paper">b<\/span>/);
});

test("migrateGlossToIsland: the old mark is retired and its value is now the new gloss island's handle", () => {
  const dir = seedDir();
  const beforeDoc = loadFromDir(dir);
  const originalOp = beforeDoc.markOps.find((op) => op.type === "gloss")!;
  assert.equal(originalOp.value, SLIP); // precondition: legacy string-valued mark

  const result = migrateGlossToIsland(dir);
  assert.equal(result.migrated, 1);

  const afterDoc = loadFromDir(dir);

  // the original op is untouched (append-only — nothing edits or deletes it)
  const stillThere = afterDoc.markOps.find((op) => op.id.agent === originalOp.id.agent && op.id.counter === originalOp.id.counter);
  assert.deepEqual(stillThere, originalOp);

  // a gloss island now exists in the record, minted under the migration's own agent
  const islandRun = [...afterDoc.store.runs()].find((r) => r.kind === "island" && r.islandType === "gloss");
  assert.ok(islandRun, "a gloss island exists");
  assert.equal(islandRun!.id.agent, "cc/gloss-migrate");
  const handle = serializePositionId(islandRun!.id);
  let bodyText = "";
  for (const r of islandRun!.slots["body"]!.store.runs()) if (r.kind === "text" && !r.deleted) bodyText += r.text;
  assert.equal(bodyText, SLIP);

  // the old mark is retired (a `remove` op over its exact original anchors) and a new `add`
  // op (same anchors) carries the handle as its value
  const glossOps = afterDoc.markOps.filter((op) => op.type === "gloss");
  assert.equal(glossOps.length, 3, "original add + migration remove + migration add");
  const removeOp = glossOps.find((op) => op.action === "remove" && op.id.agent === "cc/gloss-migrate")!;
  assert.ok(removeOp, "a remove op retires the old mark");
  assert.deepEqual(removeOp.start, originalOp.start);
  assert.deepEqual(removeOp.end, originalOp.end);
  const newAddOp = glossOps.find((op) => op.action === "add" && op.id.agent === "cc/gloss-migrate")!;
  assert.ok(newAddOp, "a new add op carries the handle");
  assert.equal(newAddOp.value, handle);
  assert.deepEqual(newAddOp.start, originalOp.start);
  assert.deepEqual(newAddOp.end, originalOp.end);

  // and the reading now resolves through the island, not the literal old value
  const html = renderInline(jsonToBlocks(serialize(afterDoc))[0]!.inline);
  assert.match(html, /data-g="a slip of paper"/);
});

test("migrateGlossToIsland: a pre-existing comment thread still resolves to its anchor text, untouched", () => {
  const dir = seedDir();
  const beforeThreads = readThreads(loadFromDir(dir));
  assert.equal(beforeThreads.length, 1);
  assert.equal(beforeThreads[0]!.anchorText, "c");

  migrateGlossToIsland(dir);

  const afterThreads = readThreads(loadFromDir(dir));
  assert.equal(afterThreads.length, 1, "no new/lost threads");
  const same = (a: Thread, b: Thread) =>
    a.handle === b.handle && a.resolved === b.resolved && a.anchorText === b.anchorText && JSON.stringify(a.anchor) === JSON.stringify(b.anchor);
  assert.ok(same(afterThreads[0]!, beforeThreads[0]!), "thread anchor/handle/resolved state is unchanged");
});

test("migrateGlossToIsland: is a no-op (writes nothing) once already migrated", () => {
  const dir = seedDir();
  migrateGlossToIsland(dir);
  const filesAfterFirst = readAllTxns(dir).map((f) => f.name).sort();

  const second = migrateGlossToIsland(dir);
  assert.equal(second.migrated, 0);
  const filesAfterSecond = readAllTxns(dir).map((f) => f.name).sort();
  assert.deepEqual(filesAfterSecond, filesAfterFirst, "no new txn file was written");
});

test("migrateGlossToIsland: writes exactly one new append-only txn file under cc/gloss-migrate", () => {
  const dir = seedDir();
  const before = new Set(readAllTxns(dir).map((f) => f.name));

  const result = migrateGlossToIsland(dir);

  const after = readAllTxns(dir).map((f) => f.name);
  const added = after.filter((n) => !before.has(n));
  assert.equal(added.length, 1, "exactly one new txn file");
  assert.equal(added[0], result.txnFile);
  assert.match(added[0]!, /^cc\/gloss-migrate\.\d+(-\d+)?\.json$/);
});
