import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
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

test("export refuses a dest inside the held root", () => {
  const held = tmp("custody-contain-held-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(held, "escaped.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /inside the held root/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("export refuses a dest inside an existing record's directory (its txns/ included)", () => {
  const held = tmp("custody-contain-record-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  // An unrelated record, outside heldRoot entirely, standing in for "any" existing record --
  // the rule is general, not scoped to held records.
  const otherRecord = join(tmp("custody-other-record-"), "other.zettel");
  mkdirSync(otherRecord, { recursive: true });
  writeFileSync(join(otherRecord, "base.json"), "{}");
  const dest = join(otherRecord, "txns", "junk.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /existing record's directory/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("birth refuses '.' and '..' as a name, and creates nothing outside heldRoot", () => {
  // A dedicated parent, not the bare OS tmpdir: other tests' fixtures land beside a
  // mkdtempSync'd directory concurrently, and a before/after diff against the shared tmpdir
  // would be flaky on that traffic alone. This parent is touched by nothing but this test.
  const parent = mkdtempSync(join(tmpdir(), "custody-dotname-parent-"));
  const held = join(parent, "held");
  mkdirSync(held, { recursive: true });
  const custody = custodyHandlers(held);
  const before = readdirSync(parent).sort();

  assert.throws(() => custody.birth("..", "julian"), /single segment/, "'..' must not escape heldRoot");
  assert.throws(() => custody.birth(".", "julian"), /single segment/, "'.' must not escape heldRoot");

  const after = readdirSync(parent).sort();
  assert.deepEqual(after, before, "nothing was created outside heldRoot");
});

test("birth refuses a bad seat before touching disk, leaving no half-born record", () => {
  const held = tmp("custody-badseat-");
  const custody = custodyHandlers(held);

  assert.throws(() => custody.birth("notebook", "../evil"), /seat/, "a pathy seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  assert.throws(() => custody.birth("notebook", "UPPER CASE"), /seat/, "an invalid-grammar seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  // The name is not burned: a GOOD seat can still birth "notebook" afterwards.
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
});

test("defaultHeldRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultHeldRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "held"));
  assert.match(defaultHeldRoot({}), /\.local\/share\/zettel\/held$/);
});
