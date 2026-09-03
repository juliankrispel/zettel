import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@zettel/collaboration";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { wakeContextFromFile } from "../src/wake-context.ts";

registerCommentIsland();

const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), "prose")));
const put = (file: { name: string; json: string }): string => {
  const dir = mkdtempSync(join(tmpdir(), "wake-context-"));
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.json);
  return dir;
};

for (const scope of ["anchored", "record"] as const) {
  test(`wakeContextFromFile: resolves a real ${scope} thread reply`, () => {
    const c = new Client("nik/x", base);
    const thread = scope === "anchored" ? c.comment(1, 6, "comment").handle : c.recordThread("post").handle;
    const reply = c.replyMarkdown(thread, "@cc/foo look", "reply", undefined, ["cc/foo"]);
    const found = wakeContextFromFile(put(reply), reply.name, c.doc);
    assert.equal(found.thread, thread);
    assert.notEqual(found.reply, null);
  });
}

test("wakeContextFromFile: missing, malformed, and non-thread files name no conversation", () => {
  const c = new Client("nik/x", base);
  const missing = mkdtempSync(join(tmpdir(), "wake-context-missing-"));
  assert.deepEqual(wakeContextFromFile(missing, "none.json", c.doc), { thread: null, reply: null });

  const malformed = { name: "nik/x.1.json", json: "{" };
  assert.deepEqual(wakeContextFromFile(put(malformed), malformed.name, c.doc), { thread: null, reply: null });

  const append = c.append("body mention", "append");
  assert.deepEqual(wakeContextFromFile(put(append), append.name, c.doc), { thread: null, reply: null });
});
