import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { deserialize, serialize, apply, tx, spliceAt, pid, materialize, type Doc } from "@zettel/model";
import { extract } from "../src/extract.ts";
import { renderHomepage } from "../src/render.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, "..", "..", "..", "site", "index.html"), "utf8");

// Locate a content block by a substring of its text: returns the marker's live offset and the
// block's full length (marker + all its text runs).
const findBlock = (doc: Doc, includes: string): { offset: number; length: number } => {
  const runs = [...doc.store.runs()];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker") {
      let text = "", len = 1;
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) { text += (runs[j] as { text: string }).text; len += (runs[j] as { text: string }).text.length; }
      if (text.includes(includes)) return { offset, length: len };
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  throw new Error(`block not found: ${includes}`);
};

test("showDeleted: a sentence deleted via a transaction is struck (with the flag) or gone (without)", () => {
  const { record, chrome } = extract(html);
  const doc = deserialize(record);

  // delete a whole quiet line via a real transaction (agent julian owns the deletion)
  const target = "There is no tree in the record";
  const { offset, length } = findBlock(doc, target);
  const edited = apply(doc, tx({ origin: "edit", agent: "julian" }, spliceAt(doc, offset, length, undefined, undefined, undefined, pid("julian", 0))));
  const editedJson = serialize(edited);

  // the live document no longer contains the sentence
  assert.ok(!materialize(edited).includes(target));

  const shown = renderHomepage(editedJson, chrome, { showDeleted: true });
  const hidden = renderHomepage(editedJson, chrome, { showDeleted: false });

  assert.match(shown, /<del data-deleted-by="julian">There is no tree in the record[^<]*<\/del>/, "struck through, deleter attributed");
  assert.ok(!hidden.includes(target), "without the flag the sentence is gone");
  assert.ok(shown.includes(target), "with the flag the sentence is visible (struck)");
});
