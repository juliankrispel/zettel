import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serialize, resolveAnchor, type Doc } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readThreads } from "@zettel/marginalia";
import { extract } from "../src/extract.ts";
import { renderHomepage } from "../src/render.ts";
import { normalizeHtml } from "../src/html.ts";

registerCommentIsland();
const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, "..", "..", "..", "site", "index.html"), "utf8");

// The global offset of `sub` inside the block whose text contains `blockIncludes`.
const offsetOf = (doc: Doc, blockIncludes: string, sub: string): number => {
  const runs = [...doc.store.runs()];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker") {
      let text = "";
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) text += (runs[j] as { text: string }).text;
      if (text.includes(blockIncludes)) return offset + 1 + text.indexOf(sub);
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  throw new Error(`not found: ${blockIncludes}`);
};

test("first-homepage-edit: an editorial edit + a gloss-anchored comment through the transport; render shows the edit, the thread lives in the record, nothing else changed", () => {
  const { record, chrome } = extract(html);

  // 1 · julian makes an editorial edit through the txn transport: Revision 3 -> Revision 4
  const julian = new Client("julian", record);
  const at = offsetOf(julian.doc, "Revision 3", "3");
  const f1 = julian.deleteRange(at, 1, "test");
  const f2 = julian.insertText(at, "4", "test");

  // 2 · advisor integrates, then anchors a comment on a gloss's range (the first gloss)
  const advisor = new Client("advisor/cli", record);
  advisor.integrate([f1, f2]);
  const glossOp = advisor.doc.markOps.find((o) => o.type === "gloss")!;
  const gFrom = resolveAnchor(advisor.doc, glossOp.start), gTo = resolveAnchor(advisor.doc, glossOp.end);
  const { file: f3 } = advisor.comment(gFrom, gTo, "test");

  // 3 · the published record = base + all three txns
  const finalDoc = loadDoc(record, [f1, f2, f3]);
  const finalJson = serialize(finalDoc);
  const out = renderHomepage(finalJson, chrome);

  // the edit appears in the HTML; the old text is gone
  assert.ok(out.includes("Revision 4"), "the edit appears in the published page");
  assert.ok(!out.includes("Revision 3"), "the old revision is gone");

  // the comment thread lives in the record (but not in the page — marginalia isn't projected)
  const threads = readThreads(finalDoc);
  assert.equal(threads.length, 1, "one comment thread in the record");
  assert.ok(!out.includes("comment-thread") && !out.includes("marginalia"), "the comment does not leak into the page");

  // nothing else changed: revert the one edit and the page is byte-identical to the original
  const baseline = renderHomepage(record, chrome);
  assert.equal(normalizeHtml(out.replace("Revision 4", "Revision 3")), normalizeHtml(baseline));
});
