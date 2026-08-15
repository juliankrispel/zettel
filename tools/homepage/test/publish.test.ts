import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { extract } from "../src/extract.ts";
import { publish } from "../src/publish.ts";
import { normalizeHtml } from "../src/html.ts";

registerCommentIsland();
const HERE = dirname(fileURLToPath(import.meta.url));
const INDEX = join(HERE, "..", "..", "..", "site", "index.html");
const html = readFileSync(INDEX, "utf8");

const scratch = (): { dir: string; chrome: string; index: string } => {
  const dir = mkdtempSync(join(tmpdir(), "hp-pub-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  const { record, chrome } = extract(html);
  writeFileSync(join(dir, "base.json"), record);
  const chromePath = join(dir, "chrome.html");
  writeFileSync(chromePath, chrome);
  return { dir, chrome: chromePath, index: join(dir, "index.html") };
};

test("publish writes an index.html golden-equal to the source when the record is the untouched extraction", () => {
  const { dir, chrome, index } = scratch();
  writeFileSync(index, html); // current file matches
  const res = publish(dir, chrome, index);
  assert.equal(res.wrote, true);
  assert.equal(normalizeHtml(readFileSync(index, "utf8")), normalizeHtml(html), "published page is golden-equal to the source");
});

test("publish REFUSES to overwrite when the untouched extraction would not reproduce the current file", () => {
  const { dir, chrome, index } = scratch();
  writeFileSync(index, "<html>a hand-edited page the record does not reproduce</html>");
  const res = publish(dir, chrome, index);
  assert.equal(res.wrote, false);
  assert.match(res.reason ?? "", /refusing to overwrite/);
});

test("publish proceeds once the record carries an edit (a txn), even if output differs from the current file", () => {
  const { dir, chrome, index } = scratch();
  const record = readFileSync(join(dir, "base.json"), "utf8");
  // an editorial edit as a txn on disk
  const c = new Client("julian", record);
  const runs = [...c.doc.store.runs()];
  let off = 0, at = -1;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker") { let t = ""; for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) t += (runs[j] as { text: string }).text; if (t.includes("Revision 3")) { at = off + 1 + t.indexOf("3"); break; } }
    off += r.kind === "text" ? r.text.length : 1;
  }
  const f1 = c.deleteRange(at, 1, "test"), f2 = c.insertText(at, "4", "test");
  for (const f of [f1, f2]) writeFileSync(join(dir, "txns", f.name), f.json);
  writeFileSync(index, html);
  const res = publish(dir, chrome, index);
  assert.equal(res.wrote, true);
  assert.ok(readFileSync(index, "utf8").includes("Revision 4"), "the edit is published");
  void serialize; // (import kept for parity with the other gates)
});
