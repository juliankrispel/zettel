import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../../butler/src/serve.ts";
import { archivesIn } from "../src/archive.ts";
import { arrangementOf, type Arrangement } from "../src/arrangement-io.ts";
import { readDir } from "../src/doc-io.ts";
import { readRecord } from "../src/read-record.ts";
import { custodyHandlers } from "../src/custody.ts";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const loader = fileURLToPath(import.meta.resolve("tsx"));

const fixture = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zettel-archive-")));
  const env = { ...process.env, ZETTEL_AGENT: "agent/archive", XDG_CONFIG_HOME: join(root, ".config"),
    XDG_DATA_HOME: join(root, ".data"), XDG_STATE_HOME: join(root, ".state"), ZETTEL_NO_BROWSER: "1" };
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", loader, entry, ...args], {
    cwd: root, env, encoding: "utf8",
  });
  const ok = (...args: string[]) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  ok("roots", "add", root);
  ok("init", "notes.zettel");
  return { root, run, ok };
};

test("the verbs append reverse claims, print exact receipts, and repeat without writing", () => {
  const { root, run, ok } = fixture();
  ok("init", "shelf.zettel");
  ok("append", "shelf.zettel", "# Working\n\n[[notes]]");
  const shelf = join(root, "shelf.zettel");
  const record = join(root, "notes.zettel");
  const original = readDir(record);
  for (const verb of ["archive", "unarchive", "archive"]) {
    const before = readDir(shelf);
    const output = ok(verb, "notes", "-m", "attention only");
    const after = readDir(shelf);
    const added = after.txns.filter((txn) => !before.txns.some((old) => old.name === txn.name));
    assert.equal(added.length, 1);
    assert.equal(output, `${verb === "archive" ? "archived" : "unarchived"} "notes" as agent/archive  txn=${added[0]!.name}\n`);
    const envelope = JSON.parse(added[0]!.json);
    assert.equal(envelope.meta.door, verb);
    assert.equal(envelope.meta.message, "attention only");
    assert.deepEqual(after.txns.filter((txn) => before.txns.some((old) => old.name === txn.name)), before.txns);
    assert.equal(ok(verb, record), `${verb}: "notes" is already ${verb === "archive" ? "archived" : "unarchived"}.\n`);
    assert.deepEqual(readDir(shelf), after, "idempotence appends no transaction");
    assert.deepEqual(readDir(record), original, "archive never changes the target record");
  }
  assert.deepEqual(archivesIn(readRecord(shelf).doc)[0]!.history.map((h) => h.archived), [true, false, true]);
  ok("append", record, "Still writable while archived.");
  assert.match(ok("read", record), /Still writable while archived\./);
  for (const verb of ["archive", "unarchive"]) {
    const before = readDir(shelf);
    const refused = run(verb, "unknown-record");
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.equal(refused.stderr, `zettel: ${verb}: no document named "unknown-record" in your roots.\n`);
    assert.deepEqual(readDir(shelf), before);
  }
});

test("a missing shelf is born only when needed, and ambiguity refuses", () => {
  const { root, run, ok } = fixture();
  const shelf = join(root, "shelf.zettel");
  assert.equal(ok("unarchive", "notes"), 'unarchive: "notes" is already unarchived.\n');
  assert.equal(existsSync(shelf), false);
  ok("archive", "notes");
  assert.equal(archivesIn(readRecord(shelf).doc)[0]!.archived, true);
  ok("init", "nested/notes.zettel");
  const refusal = run("archive", "notes");
  assert.equal(refusal.status, 1);
  assert.match(refusal.stderr, /^zettel: archive: "notes" names 2 documents:/);
  assert.match(refusal.stderr, /Use one of the longer names above\./);
  // The root-relative claim still identifies the first record after the shelf name grows.
  assert.equal(ok("archive", join(root, "notes.zettel")), `archive: ${JSON.stringify(`${root.split("/").at(-1)}/notes`)} is already archived.\n`);
});

test("the live arrangement serves state and history without hiding archived records", async (t) => {
  const { root, ok } = fixture();
  ok("init", "shelf.zettel");
  ok("append", "shelf.zettel", "# Working\n\n[[notes]]");
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), { arrangement: arrangementOf });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const arrangement = async (): Promise<Arrangement> => (await fetch(`${origin}/.shelf/arrangement`)).json();
  const before = await arrangement();
  assert.equal(before.archives, undefined);
  for (const verb of ["archive", "unarchive", "archive"]) {
    ok(verb, "notes");
    const after = await arrangement();
    const reading = archivesIn(readRecord(join(root, "shelf.zettel")).doc);
    assert.deepEqual(after.groups, before.groups);
    assert.deepEqual(after.archives, reading.map((claim) => ({ ...claim, root, name: "notes" })));
    assert.deepEqual(after.unreadable, []);
    const shelf = await (await fetch(`${origin}/`, { headers: { accept: "application/json" } })).json();
    assert.ok(shelf.some((record: { name: string }) => record.name === "notes"));
    assert.equal((await fetch(`${origin}/notes/doc`)).status, 200);
  }
});

test("signed target records can be archived; signed shelves keep the existing CLI refusal", () => {
  const { root, run, ok } = fixture();
  const keysRoot = join(root, ".keys");
  const custody = custodyHandlers(root, { keysRoot });
  custody.birth("signed-target", "julian", { clear: true });
  ok("archive", "signed-target");
  assert.equal(archivesIn(readRecord(join(root, "shelf.zettel")).doc)[0]!.record, "signed-target.zettel");

  const signedRoot = join(root, "signed");
  custodyHandlers(signedRoot, { keysRoot }).birth("shelf", "julian", { clear: true });
  ok("init", "signed/target.zettel");
  ok("roots", "remove", root);
  ok("roots", "add", signedRoot);
  const before = readDir(join(signedRoot, "shelf.zettel"));
  const refused = run("archive", "target");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /this record is signed, and no CLI verb can sign/);
  assert.deepEqual(readDir(join(signedRoot, "shelf.zettel")), before);
});
