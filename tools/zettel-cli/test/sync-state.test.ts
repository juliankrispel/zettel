import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, mintKeypair, recordIdOf, signTxnFile } from "@zettel/collaboration";
import { doc, serialize } from "@zettel/model";
import { loadBinding, RecordIdCollision } from "../src/sync-state.ts";

test("shelf identity checks reuse unchanged files and still detect new, replaced, removed, and aliased records", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "sync-identity-cache-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = serialize(doc());
  const key = mintKeypair();
  const founding = signTxnFile(new Client("agent/demo", base).birth("test", 0), {
    key: key.publicKey, grant: { seat: "agent/demo", keys: [key.publicKey] },
  }, key.privateKeyPem);
  const id = recordIdOf([founding])!;
  const original = join(root, "original.zettel");
  const copy = join(root, "copy.zettel");
  for (const dir of [original, copy]) {
    fs.mkdirSync(join(dir, "txns", "agent"), { recursive: true });
    fs.writeFileSync(join(dir, "base.json"), base);
  }
  fs.writeFileSync(join(original, "txns", founding.name), founding.json);
  const sync = join(root, "sync");
  const check = () => loadBinding(sync, id, [original, copy], original);
  check();
  let reads = 0;
  const realRead = fs.readFileSync;
  const mocked = t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]).startsWith(copy)) reads++;
    return realRead(...args);
  });
  syncBuiltinESMExports();
  try {
    check(); check();
    assert.equal(reads, 0, "unchanged shelf records must not be reread on every sync boundary");
    fs.writeFileSync(join(copy, "txns", founding.name), founding.json);
    assert.throws(check, RecordIdCollision, "a namespaced arrival invalidates the empty-record result");
    fs.writeFileSync(join(copy, "txns", founding.name), "{}");
    assert.doesNotThrow(check, "same file count, changed bytes invalidate the old identity");
    fs.writeFileSync(join(copy, "txns", founding.name), founding.json);
    assert.throws(check, RecordIdCollision, "same-count replacement cannot hide a collision");
    fs.unlinkSync(join(copy, "txns", founding.name));
    assert.doesNotThrow(check);
    const alias = join(root, "alias.zettel");
    fs.symlinkSync(original, alias);
    assert.doesNotThrow(() => loadBinding(sync, id, [alias, original], original));
    fs.renameSync(copy, join(root, "moved.zettel"));
    fs.cpSync(original, copy, { recursive: true });
    assert.throws(check, RecordIdCollision, "replacing a directory at the same path is detected");
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});
