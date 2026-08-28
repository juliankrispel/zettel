import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDoc, docDigest } from "@zettel/collaboration";
import { custodyHandlers, defaultHeldRoot } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("birth makes a held record shaped exactly like zettel init's", () => {
  const held = tmp("custody-birth-");
  const custody = custodyHandlers(held);
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")), "an empty serialized base");
  const { baseJson, txns } = readDir(dir);
  assert.equal(txns.length, 1, "one birth transaction, under the caller's seat");
  assert.match(txns[0]!.name, /^julian\.\d+(-\d+)?\.json$/, "range-token filename, allocator rules inherited");
  // The birth must replay: a base that cannot load is a record that cannot live.
  loadDoc(baseJson, txns, (bad) => assert.fail(`quarantined: ${JSON.stringify(bad)}`));
});

test("birth refuses a second record of the same name, a pathy name, and an empty seat", () => {
  const held = tmp("custody-refuse-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  assert.throws(() => custody.birth("notebook", "julian"), /already/);
  assert.throws(() => custody.birth("a/b", "julian"), /single segment/);
  assert.throws(() => custody.birth("elsewhere", ""), /seat/);
});

test("export copies byte-faithfully and proves it by digest and count", () => {
  const held = tmp("custody-export-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(tmp("custody-dest-"), "notebook.zettel");
  const receipt = custody.exportTo(dir, dest);
  assert.equal(receipt.dest, dest);
  assert.equal(receipt.txns, 1);
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "every txn file byte-identical");
  assert.equal(docDigest(loadDoc(a.baseJson, a.txns)), docDigest(loadDoc(b.baseJson, b.txns)));
  // The held record REMAINS live and authoritative — export is a snapshot, not a move (spec §5).
  assert.ok(existsSync(join(dir, "base.json")));
  assert.throws(() => custody.exportTo(dir, dest), /already exists/, "export refuses to overwrite");
});

test("defaultHeldRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultHeldRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "held"));
  assert.match(defaultHeldRoot({}), /\.local\/share\/zettel\/held$/);
});
