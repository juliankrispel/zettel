import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDir } from "../src/doc-io.ts";
import { cmdEdit } from "../src/edit.ts";
import { runWatch } from "../src/watch/index.ts";

// A record beside a bare path of the same name: `<dir>` holds nothing, `<dir>.zettel` is real.
const fixture = (): { root: string; bare: string } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-hint-"));
  const bare = join(root, "plainbox");
  mkdirSync(join(`${bare}.zettel`, "txns"), { recursive: true });
  writeFileSync(join(`${bare}.zettel`, "base.json"), '{"v":1,"runs":[],"markOps":[]}');
  return { root, bare };
};

test("readDir names the record the caller meant", () => {
  const { root, bare } = fixture();
  try {
    assert.throws(() => readDir(bare), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("edit names the record the caller meant — before it ever looks for a server", async () => {
  const { root, bare } = fixture();
  try {
    await assert.rejects(cmdEdit(bare, "cc/test", { argv: [] }), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watch names the record the caller meant", () => {
  const { root, bare } = fixture();
  try {
    assert.throws(() => runWatch(bare, "cc/test"), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// THE ARM THAT KEEPS IT CONTAINED. With no record beside it, every message must be exactly what it
// was before this clause existed -- a hint that fires on ordinary absence is noise on every miss.
test("with no record beside it, the refusals are unchanged", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-hint-none-"));
  const bare = join(root, "nothing-here");
  try {
    assert.throws(() => readDir(bare), (err: Error) => {
      assert.equal(err.message, `zettel: no base.json in ${bare}`);
      return true;
    });
    await assert.rejects(cmdEdit(bare, "cc/test", { argv: [] }), (err: Error) => {
      assert.equal(err.message, `edit: no base.json in ${bare}. Run 'zettel init ${bare}' first.`);
      return true;
    });
    assert.throws(() => runWatch(bare, "cc/test"), (err: Error) => {
      assert.equal(err.message, `no base.json in ${bare} — not a record directory`);
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
